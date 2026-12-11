import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { HOLDING_STATUSES, RORO_OPERATION_CODES, normalizeVin, type AppointmentCheck } from '@docka/shared';
import { AppError } from '../common/errors';

const sqlList = (xs: readonly string[]) => xs.map((x) => `'${x}'`).join(', ');
const DEFAULT_MAX_VINS = 12;

/** O terminal é de veículos (tem configuração Ro-Ro) e a operação é de veículos? Devolve o limite de VINs por cegonha. */
export async function roroGate(db: PoolClient, facilityId: string, opCode: string | null): Promise<{ maxVins: number } | null> {
  const s = (await db.query(`SELECT settings->'roro' AS r FROM facilities WHERE id = $1`, [facilityId])).rows[0]?.r;
  if (!s) return null;
  if (opCode && !(RORO_OPERATION_CODES as readonly string[]).includes(opCode)) return null;
  const n = Number(s.carrierMaxVins);
  return { maxVins: Number.isInteger(n) && n > 0 ? n : DEFAULT_MAX_VINS };
}

/**
 * SAV no terminal de veículos: cada VIN da cegonha existe no terminal, está no fluxo e na situação certos,
 * não tem bloqueio ativo e não está em outro agendamento. Devolve os veículos, na ordem da lista.
 * Na entrega (Veículos – descarga) o veículo é de exportação e ainda é esperado; na retirada (Veículos – carga), de importação e no pátio.
 */
export async function roroCarrierChecks(
  db: PoolClient,
  facilityId: string,
  opCode: string,
  vins: string[],
  add: (key: string, level: AppointmentCheck['level'], values?: AppointmentCheck['values']) => void,
  ignoreAppointment: string | null,
): Promise<string[]> {
  const gate = await roroGate(db, facilityId, opCode);
  if (!gate) {
    if (vins.length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { vins: 'appointments.errors.vinsNotRoro' });
    return [];
  }
  if (!vins.length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { vins: 'appointments.errors.noVins' });
  if (vins.length > gate.maxVins) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { vins: 'appointments.errors.tooManyVins' });
  const out = opCode === 'VEHICLE_OUT';
  const ids: string[] = [];
  const seen = new Set<string>();
  let ok = 0;
  for (const raw of vins) {
    const code = normalizeVin(raw);
    const r = (
      await db.query(
        `SELECT v.id, v.vin, v.model, v.flow, v.status,
                ARRAY(SELECT h.hold_type FROM vehicle_holds h WHERE h.vehicle_id = v.id AND h.released_at IS NULL ORDER BY 1) AS holds,
                (SELECT c.status FROM carrier_load_items c WHERE c.appointment_id = $3 AND c.cargo_vehicle_id = v.id) AS mine
           FROM cargo_vehicles v
          WHERE v.facility_id = $1 AND v.status <> 'cancelled'
            AND (v.vin = $2 OR v.vin = upper($4) OR (length($2) BETWEEN 6 AND 16 AND right(v.vin, length($2)) = $2))
          ORDER BY (v.vin = $2) DESC, v.vin LIMIT 2`,
        [facilityId, code, ignoreAppointment, raw.trim()],
      )
    ).rows;
    const v = r.length === 1 || (r.length > 1 && r[0].vin === code) ? r[0] : null;
    if (!v) {
      add(r.length > 1 ? 'roro.vinAmbiguous' : 'roro.vinNotFound', 'error', { vin: raw.trim().toUpperCase() });
      continue;
    }
    if (seen.has(v.id)) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { vins: 'appointments.errors.vinTwice' });
    seen.add(v.id);
    ids.push(v.id);
    // já conferido nesta cegonha: não confere de novo a situação (o veículo já está na cegonha ou no pátio)
    if (v.mine && v.mine !== 'pending') {
      ok++;
      continue;
    }
    let bad = false;
    if (out && v.flow !== 'import') (add('roro.vinNotImport', 'error', { vin: v.vin }), (bad = true));
    else if (!out && v.flow === 'import') (add('roro.vinNotExport', 'error', { vin: v.vin }), (bad = true));
    else if (out && !['discharged', 'in_yard', 'held'].includes(v.status)) (add('roro.vinNotInYard', 'error', { vin: v.vin, status: v.status }), (bad = true));
    else if (!out && v.status !== 'expected') (add('roro.vinNotExpected', 'error', { vin: v.vin, status: v.status }), (bad = true));
    if (v.holds.length) (add('roro.vinHeld', 'error', { vin: v.vin, holds: v.holds.join(', ') }), (bad = true));
    const busy = (
      await db.query(
        `SELECT a.reference FROM carrier_load_items c JOIN appointments a ON a.id = c.appointment_id
          WHERE c.cargo_vehicle_id = $1 AND a.status IN (${sqlList(HOLDING_STATUSES)}) AND a.id IS DISTINCT FROM $2 AND c.status <> 'refused' LIMIT 1`,
        [v.id, ignoreAppointment],
      )
    ).rows[0];
    if (busy) (add('roro.vinBooked', 'error', { vin: v.vin, ref: busy.reference }), (bad = true));
    if (!bad) ok++;
  }
  if (ok) add('roro.vinsOk', 'ok', { n: ok, total: vins.length });
  return ids;
}
