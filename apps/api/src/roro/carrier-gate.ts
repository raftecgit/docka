import type { PoolClient } from 'pg';
import type { AppointmentCheck } from '@docka/shared';
import { roroGate } from './carrier-checks';

const TENANT = `NULLIF(current_setting('app.tenant_id', true), '')::uuid`;
const USER = `NULLIF(current_setting('app.user_id', true), '')::uuid`;

/**
 * Saída da cegonha no gate do terminal de veículos: só com a conferência de todos os VINs e o handover assinado;
 * na retirada, nenhum VIN carregado pode ter ganhado bloqueio depois da conferência.
 */
export async function roroGateOutChecks(
  db: PoolClient,
  v: { facility_id: string; appointment_id: string; op_code: string },
  add: (key: string, level: AppointmentCheck['level'], values?: AppointmentCheck['values']) => void,
) {
  if (!(await roroGate(db, v.facility_id, v.op_code))) return;
  const items = (
    await db.query(
      `SELECT c.status, v.vin, ARRAY(SELECT h.hold_type FROM vehicle_holds h WHERE h.vehicle_id = v.id AND h.released_at IS NULL ORDER BY 1) AS holds
         FROM carrier_load_items c JOIN cargo_vehicles v ON v.id = c.cargo_vehicle_id WHERE c.appointment_id = $1`,
      [v.appointment_id],
    )
  ).rows;
  if (!items.length) return;
  const pending = items.filter((i) => i.status === 'pending').length;
  if (pending) add('gate.roro.pending', 'error', { n: pending });
  const h = (await db.query(`SELECT 1 FROM roro_handovers WHERE appointment_id = $1`, [v.appointment_id])).rowCount;
  if (!h) add('gate.roro.noHandover', 'error');
  if (v.op_code === 'VEHICLE_OUT') {
    for (const i of items.filter((x) => x.status !== 'refused' && x.holds.length)) add('gate.roro.held', 'error', { vin: i.vin, holds: i.holds.join(', ') });
  }
  if (!pending && h) add('gate.roro.ok', 'ok', { n: items.filter((i) => i.status !== 'refused').length });
}

/** Na saída da cegonha cheia, todos os VINs carregados nela são entregues de uma vez. */
export async function roroGateOut(db: PoolClient, v: { facility_id: string; appointment_id: string; op_code: string; reference: string; vehicle_plate: string | null }) {
  if (v.op_code !== 'VEHICLE_OUT' || !(await roroGate(db, v.facility_id, v.op_code))) return;
  const rows = (
    await db.query(
      `UPDATE cargo_vehicles x SET status = 'delivered', departed_at = now(), storage_unit_id = NULL, yard_slot = NULL
         FROM carrier_load_items c WHERE c.appointment_id = $1 AND c.cargo_vehicle_id = x.id AND c.status IN ('done','damaged') AND x.status = 'on_carrier'
       RETURNING x.id`,
      [v.appointment_id],
    )
  ).rows;
  for (const r of rows) {
    await db.query(
      `INSERT INTO vehicle_events (tenant_id, facility_id, vehicle_id, event_type, user_id, source, data) VALUES (${TENANT}, $1, $2, 'delivered', ${USER}, 'gate', $3)`,
      [v.facility_id, r.id, JSON.stringify({ appointment: v.reference, plate: v.vehicle_plate })],
    );
  }
}
