import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { RORO_OPERATION_CODES, type CarrierCheck, type CarrierItem, type CarrierVisit, type CarrierVisitRow, type TransitPass } from '@docka/shared';
import { AppError } from '../common/errors';
import { PATH } from './roro.repository';
import { YardRepository } from './yard.repository';

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const TENANT = `NULLIF(current_setting('app.tenant_id', true), '')::uuid`;
const USER = `NULLIF(current_setting('app.user_id', true), '')::uuid`;
const conflict = (code: string, values?: Record<string, unknown>) => new AppError(code, HttpStatus.CONFLICT, undefined, values);
export const carrierNotFound = () => new AppError('roro.carrier.errors.notFound', HttpStatus.NOT_FOUND);
const OPS = `(${RORO_OPERATION_CODES.map((c) => `'${c}'`).join(',')})`;

const VISIT_SQL = `SELECT a.id, a.reference, a.status, a.facility_id, o.code AS op_code, s.starts_at, upper(s.period) AS ends_at,
        COALESCE(c.trade_name, c.legal_name) AS carrier, c.cnpj, d.full_name AS driver, d.cpf, d.id_document_type, d.id_document_number,
        ve.plate, tr.plate AS trailer_plate, f.code AS facility_code, f.name AS facility_name,
        (SELECT tv.status FROM truck_visits tv WHERE tv.appointment_id = a.id ORDER BY tv.pre_gate_at DESC NULLS LAST LIMIT 1) AS visit_status,
        (SELECT count(*)::int FROM carrier_load_items x WHERE x.appointment_id = a.id) AS vins,
        (SELECT count(*)::int FROM carrier_load_items x WHERE x.appointment_id = a.id AND x.status <> 'pending') AS checked,
        h.done_at AS handover_at, h.signer_name, h.signer_doc, h.key_receipt_id, kr.number AS key_receipt_number
   FROM appointments a JOIN time_slots s ON s.id = a.slot_id JOIN operation_types o ON o.id = s.operation_type_id
   JOIN companies c ON c.id = a.company_id JOIN facilities f ON f.id = a.facility_id
   LEFT JOIN drivers d ON d.id = a.driver_id LEFT JOIN vehicles ve ON ve.id = a.vehicle_id LEFT JOIN trailers tr ON tr.id = a.trailer_id
   LEFT JOIN roro_handovers h ON h.appointment_id = a.id LEFT JOIN roro_key_receipts kr ON kr.id = h.key_receipt_id`;

export class CarrierRepository {
  readonly yard: YardRepository;
  constructor(
    private readonly db: PoolClient,
    permissions: string[],
  ) {
    this.yard = new YardRepository(db, permissions);
  }

  private rowOf(x: any): CarrierVisitRow {
    return {
      id: x.id, reference: x.reference, direction: x.op_code === 'VEHICLE_OUT' ? 'out' : 'in', status: x.status, visitStatus: x.visit_status,
      startsAt: iso(x.starts_at)!, endsAt: iso(x.ends_at)!, carrier: x.carrier, driver: x.driver, plate: x.plate, trailerPlate: x.trailer_plate,
      vins: x.vins, checked: x.checked, handoverAt: iso(x.handover_at),
    };
  }

  /** Cegonhas do dia no terminal de veículos (agendamentos do SAV com VINs). */
  async list(facilityId: string, date: string): Promise<CarrierVisitRow[]> {
    await this.yard.roro.facility(facilityId);
    const r = await this.db.query(
      `${VISIT_SQL}
        WHERE a.facility_id = $1 AND o.code IN ${OPS} AND a.status NOT IN ('cancelled','rejected')
          AND (s.starts_at AT TIME ZONE 'America/Sao_Paulo')::date = $2::date
          AND EXISTS (SELECT 1 FROM carrier_load_items x WHERE x.appointment_id = a.id)
        ORDER BY (a.status IN ('arrived','in_process')) DESC, s.starts_at, a.reference`,
      [facilityId, date],
    );
    return r.rows.map((x) => this.rowOf(x));
  }

  private async visit(id: string) {
    const x = (await this.db.query(`${VISIT_SQL} WHERE a.id = $1 AND o.code IN ${OPS}`, [id])).rows[0];
    if (!x) throw carrierNotFound();
    return x;
  }

  async get(id: string): Promise<CarrierVisit> {
    const x = await this.visit(id);
    const items = await this.db.query(
      `SELECT c.id AS item_id, c.status, c.gate_check, c.gate_note, c.scanned_at, u.name AS scanned_name,
              v.id, v.vin, v.brand, v.model, v.color, v.status AS vstatus,
              CASE WHEN su.id IS NOT NULL THEN ${PATH('su')} END AS position,
              CASE WHEN v.no_key THEN NULL WHEN kb.id IS NOT NULL THEN kb.code || ' · ' || v.key_slot WHEN v.key_holder IS NOT NULL THEN v.key_holder ELSE v.key_location END AS key_place,
              ARRAY(SELECT h.hold_type FROM vehicle_holds h WHERE h.vehicle_id = v.id AND h.released_at IS NULL ORDER BY 1) AS holds,
              ARRAY(SELECT t.kind FROM vehicle_troubles t WHERE t.vehicle_id = v.id AND t.resolved_at IS NULL ORDER BY 1) AS troubles
         FROM carrier_load_items c JOIN cargo_vehicles v ON v.id = c.cargo_vehicle_id
         LEFT JOIN storage_units su ON su.id = v.storage_unit_id LEFT JOIN roro_key_boxes kb ON kb.id = v.key_box_id LEFT JOIN users u ON u.id = c.scanned_by
        WHERE c.appointment_id = $1 ORDER BY c.seq, v.vin`,
      [id],
    );
    const atTerminal = x.visit_status === 'in_yard';
    const doc = x.id_document_type === 'CPF' && x.cpf ? `CPF ${x.cpf}` : x.id_document_number ? `${x.id_document_type} ${x.id_document_number}` : null;
    return {
      ...this.rowOf(x),
      carrierDoc: x.cnpj,
      driverDoc: doc,
      items: items.rows.map(
        (i): CarrierItem => ({
          itemId: i.item_id, vehicleId: i.id, vin: i.vin, make: i.brand, model: i.model, color: i.color, vehicleStatus: i.vstatus, position: i.position,
          key: i.key_place, holds: i.holds, troubles: i.troubles, itemStatus: i.status, gateCheck: i.gate_check, gateNote: i.gate_note,
          checkedAt: iso(i.scanned_at), checkedBy: i.scanned_name,
        }),
      ),
      handoverSigner: x.signer_name,
      handoverDoc: x.signer_doc,
      keyReceipt: x.key_receipt_id ? { id: x.key_receipt_id, number: x.key_receipt_number } : null,
      canCheck: atTerminal && !x.handover_at,
      canHandover: atTerminal && !x.handover_at && items.rows.length > 0 && items.rows.every((i) => i.status !== 'pending'),
    };
  }

  /**
   * Confere um VIN da cegonha (com o caminhão dentro do terminal, antes do handover):
   *  retirada — OK/avaria: o veículo sobe na cegonha (sem bloqueio ativo); recusado: fica no pátio;
   *  entrega  — OK: o veículo é recebido (sem posição, até ir para a faixa); avaria: recebido com bloqueio de avaria; recusado: não entra.
   */
  async check(id: string, itemId: string, result: CarrierCheck, note: string | null) {
    const x = await this.visit(id);
    if (x.visit_status !== 'in_yard') throw conflict('roro.carrier.errors.notInside');
    if (x.handover_at) throw conflict('roro.carrier.errors.handedOver');
    const it = (await this.db.query(`SELECT * FROM carrier_load_items WHERE id = $1 AND appointment_id = $2 FOR UPDATE`, [itemId, id])).rows[0];
    if (!it) throw carrierNotFound();
    if (it.status !== 'pending') throw conflict('roro.carrier.errors.checked');
    const v = (await this.db.query(`SELECT * FROM cargo_vehicles WHERE id = $1 FOR UPDATE`, [it.cargo_vehicle_id])).rows[0];
    const out = x.op_code === 'VEHICLE_OUT';
    const ev = (type: string, data: Record<string, unknown>) => this.yard.roro.event(v.id, v.facility_id, type as never, { appointment: x.reference, plate: x.plate, ...data }, null, v.storage_unit_id, 'gate');
    if (result !== 'refused') {
      if (out) {
        const holds = (await this.db.query(`SELECT hold_type FROM vehicle_holds WHERE vehicle_id = $1 AND released_at IS NULL ORDER BY 1`, [v.id])).rows.map((h) => h.hold_type);
        if (holds.length) throw conflict('roro.carrier.errors.held', { vin: v.vin, holds: holds.join(', ') });
        if (!['discharged', 'in_yard', 'held'].includes(v.status)) throw conflict('roro.carrier.errors.notInYard', { vin: v.vin });
        await this.db.query(`UPDATE cargo_vehicles SET status = 'on_carrier', storage_unit_id = NULL, yard_slot = NULL WHERE id = $1`, [v.id]);
        await ev('on_carrier', { check: result, note });
      } else {
        if (v.status !== 'expected') throw conflict('roro.carrier.errors.notExpected', { vin: v.vin });
        await this.db.query(`UPDATE cargo_vehicles SET status = 'in_yard', arrived_at = now() WHERE id = $1`, [v.id]);
        await ev('received', { via: 'gate', check: result, note });
        if (result === 'damage') {
          const reason = `Avaria no recebimento da cegonha ${x.reference}: ${note}`;
          const h = await this.db.query(
            `INSERT INTO vehicle_holds (tenant_id, vehicle_id, hold_type, reason, applied_by, source) VALUES (${TENANT}, $1, 'damage', $2, ${USER}, 'inspection') ON CONFLICT DO NOTHING RETURNING id`,
            [v.id, reason],
          );
          if (h.rowCount) await this.yard.roro.event(v.id, v.facility_id, 'held', { holdType: 'damage', reason }, null, null, 'gate');
        }
      }
      await this.yard.roro.event(v.id, v.facility_id, 'inspected', { moment: out ? 'gate_out' : 'gate_in', result, note, appointment: x.reference }, null, null, 'gate');
    }
    await this.db.query(
      `UPDATE carrier_load_items SET status = $2, gate_check = $3, gate_note = $4, scanned_at = now(), scanned_by = ${USER} WHERE id = $1`,
      [itemId, result === 'refused' ? 'refused' : result === 'damage' ? 'damaged' : 'done', result === 'refused' ? null : result, note],
    );
    if (x.status === 'arrived') await this.db.query(`UPDATE appointments SET status = 'in_process' WHERE id = $1`, [id]);
  }

  /**
   * Handover: o motorista assina com todos os VINs conferidos. Na retirada, as chaves que estão com o terminal
   * vão junto (recibo de chaves para a cegonha).
   */
  async handover(id: string, signerName: string, signerDoc: string | null, signatureKey: string) {
    const v = await this.get(id);
    if (v.handoverAt) throw conflict('roro.carrier.errors.handedOver');
    if (v.visitStatus !== 'in_yard') throw conflict('roro.carrier.errors.notInside');
    if (v.items.some((i) => i.itemStatus === 'pending')) throw conflict('roro.carrier.errors.pending', { n: v.items.filter((i) => i.itemStatus === 'pending').length });
    const x = await this.visit(id);
    let receipt: string | null = null;
    if (v.direction === 'out') {
      const withKeys = (
        await this.db.query(
          `SELECT v.id FROM carrier_load_items c JOIN cargo_vehicles v ON v.id = c.cargo_vehicle_id
            WHERE c.appointment_id = $1 AND c.status IN ('done','damaged') AND NOT v.no_key AND v.key_holder IS NULL ORDER BY c.seq`,
          [id],
        )
      ).rows.map((r) => r.id);
      if (withKeys.length) {
        receipt = await this.yard.handover({
          facilityId: x.facility_id, vehicleIds: withKeys, partyKind: 'carrier', partyName: signerName, partyDoc: signerDoc, plate: x.plate,
          notes: `Cegonha ${x.reference} · ${x.carrier}`,
        });
      }
    }
    await this.db.query(
      `INSERT INTO roro_handovers (appointment_id, tenant_id, facility_id, signer_name, signer_doc, signature_key, key_receipt_id, done_by)
       VALUES ($1, ${TENANT}, $2, $3, $4, $5, $6, ${USER})`,
      [id, x.facility_id, signerName, signerDoc, signatureKey, receipt],
    );
  }

  async signatureKey(id: string) {
    return (await this.db.query(`SELECT signature_key FROM roro_handovers WHERE appointment_id = $1`, [id])).rows[0]?.signature_key as string | undefined;
  }
  async raw(id: string) {
    return this.visit(id);
  }

  /** Transit Pass: um por veículo que sai na cegonha (depois do handover). */
  async transitPass(id: string): Promise<TransitPass> {
    const x = await this.visit(id);
    if (x.op_code !== 'VEHICLE_OUT') throw conflict('roro.carrier.errors.passOut');
    if (!x.handover_at) throw conflict('roro.carrier.errors.noHandover');
    const r = await this.db.query(
      `SELECT v.vin, v.brand, v.model, v.color, v.bl_booking, vs.name || COALESCE(' · ' || vv.voyage_in, '') AS vessel
         FROM carrier_load_items c JOIN cargo_vehicles v ON v.id = c.cargo_vehicle_id
         LEFT JOIN vessel_visits vv ON vv.id = v.vessel_visit_id LEFT JOIN vessels vs ON vs.id = vv.vessel_id
        WHERE c.appointment_id = $1 AND c.status IN ('done','damaged') ORDER BY c.seq, v.vin`,
      [id],
    );
    return {
      reference: x.reference, facility: `${x.facility_code} · ${x.facility_name}`, carrier: x.carrier, driver: x.signer_name ?? x.driver, plate: x.plate,
      issuedAt: iso(x.handover_at)!,
      vehicles: r.rows.map((v) => ({
        vin: v.vin, make: v.brand, model: v.model, color: v.color, vessel: v.vessel, bl: v.bl_booking, qr: `DOCKA-TP:${x.reference}:${v.vin}`,
      })),
    };
  }
}
