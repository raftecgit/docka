import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  isContainerNumber,
  type AppointmentCheck,
  type GateActivity,
  type GateInput,
  type GateItem,
  type GateLane,
  type GateQueueItem,
  type GateStage,
  type GateVerdict,
  type GateVisit,
} from '@docka/shared';
import { AppError } from '../common/errors';
import { roroGateOut, roroGateOutChecks } from '../roro/carrier-gate';
import { AppointmentsRepository } from '../appointments/appointments.repository';

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const minutes = (ms: number) => Math.round(ms / 60000);

export const visitNotFound = () => new AppError('gate.errors.visitNotFound', HttpStatus.NOT_FOUND);

const VISIT = `
  SELECT v.*, a.reference, a.status AS appt_status, a.facility_id AS appt_facility, a.slot_id, a.is_priority, a.company_id AS appt_company,
         s.starts_at, upper(s.period) AS ends_at, o.code AS op_code, o.name AS op_name, o.direction AS op_direction,
         COALESCE(c.trade_name, c.legal_name) AS company_name, d.full_name AS driver_name, d.cpf, d.id_document_type, d.id_document_number,
         d.user_id AS driver_user_id, cl.name AS called_lane_name
    FROM truck_visits v
    JOIN appointments a ON a.id = v.appointment_id
    JOIN time_slots s ON s.id = a.slot_id
    JOIN operation_types o ON o.id = s.operation_type_id
    JOIN companies c ON c.id = a.company_id
    LEFT JOIN drivers d ON d.id = v.driver_id
    LEFT JOIN facility_areas cl ON cl.id = v.called_lane_id`;

type Lane = { id: string; facility_id: string; direction: GateStage; status: string; code: string; name: string };

export class GateRepository {
  private readonly appts: AppointmentsRepository;
  constructor(private readonly db: PoolClient) {
    this.appts = new AppointmentsRepository(db);
  }

  /* ---------------------------------------------------------------- */
  /* Pistas, fila, movimentos                                          */
  /* ---------------------------------------------------------------- */

  async lanes(facilityId: string): Promise<GateLane[]> {
    // aproveita para dar no-show em quem passou da tolerância de atraso
    await this.db.query(`SELECT mark_no_shows($1)`, [facilityId]);
    const r = await this.db.query(
      `SELECT id, code, name, CASE area_type WHEN 'gate_in' THEN 'in' ELSE 'out' END AS direction, status, status_reason, status_since
         FROM facility_areas WHERE facility_id = $1 AND area_type IN ('gate_in', 'gate_out') AND active
        ORDER BY CASE area_type WHEN 'gate_in' THEN 0 ELSE 1 END, code`,
      [facilityId],
    );
    return r.rows.map((x) => ({ id: x.id, code: x.code, name: x.name, direction: x.direction, status: x.status, statusReason: x.status_reason, statusSince: iso(x.status_since) }));
  }

  async lane(id: string): Promise<Lane> {
    const r = await this.db.query(
      `SELECT id, facility_id, code, name, status, CASE area_type WHEN 'gate_in' THEN 'in' ELSE 'out' END AS direction
         FROM facility_areas WHERE id = $1 AND area_type IN ('gate_in', 'gate_out')`,
      [id],
    );
    if (!r.rowCount) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { laneId: 'catalog.invalidRef' });
    return r.rows[0];
  }

  async queue(facilityId: string, stage: GateStage): Promise<GateQueueItem[]> {
    const tol = (await this.db.query(`SELECT * FROM gate_settings($1)`, [facilityId])).rows[0];
    const r = await this.db.query(
      `${VISIT.replace('SELECT v.*', `SELECT v.*, ve.plate AS cur_plate,
          EXISTS (SELECT 1 FROM appointment_items i JOIN cargo_holds h ON h.active AND h.facility_id = v.facility_id AND h.container_number = i.container_number
                   WHERE i.appointment_id = v.appointment_id) AS held`)}
       LEFT JOIN vehicles ve ON ve.id = a.vehicle_id
       WHERE v.facility_id = $1 AND v.status = ANY($2)
       ORDER BY ${stage === 'in' ? 'v.pre_gate_at' : 'v.gate_in_at'} NULLS LAST`,
      [facilityId, stage === 'in' ? ['pre_gate', 'troubled'] : ['in_yard']],
    );
    const now = Date.now();
    return r.rows.map((x) => {
      let flag: GateQueueItem['flag'] = 'ok';
      let key = 'ok';
      if (stage === 'in') {
        const early = minutes(Date.parse(x.starts_at) - now);
        const late = minutes(now - Date.parse(x.ends_at));
        if (x.status === 'troubled') [flag, key] = ['warn', 'counter'];
        else if (x.held && x.op_direction !== 'in') [flag, key] = ['error', 'hold'];
        else if (early > tol.early_min) [flag, key] = ['error', 'tooEarly'];
        else if (late > tol.late_min) [flag, key] = ['error', 'tooLate'];
        else if (early > 0) [flag, key] = ['warn', 'early'];
        else if (late > 0) [flag, key] = ['warn', 'late'];
      } else if (x.held && x.op_direction !== 'in') [flag, key] = ['error', 'hold'];
      return {
        visitId: x.id,
        appointmentId: x.appointment_id,
        reference: x.reference,
        plate: x.vehicle_plate ?? x.cur_plate,
        trailerPlate: x.trailer_plate,
        operationTypeName: x.op_name,
        companyName: x.company_name,
        driverName: x.driver_name,
        startsAt: iso(x.starts_at)!,
        endsAt: iso(x.ends_at)!,
        since: iso(stage === 'in' ? x.pre_gate_at : x.gate_in_at)!,
        visitStatus: x.status,
        method: x.arrival_method,
        driverApp: !!x.driver_user_id,
        calledAt: iso(x.called_at),
        flag,
        flagKey: key,
      };
    });
  }

  async activity(facilityId: string): Promise<GateActivity> {
    const day = `(now() AT TIME ZONE f.timezone)::date`;
    const local = (col: string) => `(${col} AT TIME ZONE f.timezone)::date = ${day}`;
    const r = await this.db.query(
      `SELECT * FROM (
         SELECT v.gate_in_at AS at, 'in' AS kind, v.vehicle_plate, a.reference, o.name AS op, NULL::text AS detail, v.override_reason IS NOT NULL AS overridden
           FROM truck_visits v JOIN facilities f ON f.id = v.facility_id JOIN appointments a ON a.id = v.appointment_id
           JOIN time_slots s ON s.id = a.slot_id JOIN operation_types o ON o.id = s.operation_type_id
          WHERE v.facility_id = $1 AND v.gate_in_at IS NOT NULL AND ${local('v.gate_in_at')}
         UNION ALL
         SELECT v.gate_out_at, 'out', v.vehicle_plate, a.reference, o.name, v.turn_time_min::text, false
           FROM truck_visits v JOIN facilities f ON f.id = v.facility_id JOIN appointments a ON a.id = v.appointment_id
           JOIN time_slots s ON s.id = a.slot_id JOIN operation_types o ON o.id = s.operation_type_id
          WHERE v.facility_id = $1 AND v.gate_out_at IS NOT NULL AND ${local('v.gate_out_at')}
         UNION ALL
         SELECT v.updated_at, CASE v.status WHEN 'rejected' THEN 'rejected' ELSE 'counter' END, v.vehicle_plate, a.reference, o.name,
                COALESCE(v.reject_reason, v.counter_reason), false
           FROM truck_visits v JOIN facilities f ON f.id = v.facility_id JOIN appointments a ON a.id = v.appointment_id
           JOIN time_slots s ON s.id = a.slot_id JOIN operation_types o ON o.id = s.operation_type_id
          WHERE v.facility_id = $1 AND v.status IN ('rejected', 'troubled') AND ${local('v.updated_at')}
       ) e ORDER BY at DESC LIMIT 12`,
      [facilityId],
    );
    const s = (
      await this.db.query(
        `SELECT count(*) FILTER (WHERE v.gate_in_at IS NOT NULL AND ${local('v.gate_in_at')})::int AS "in",
                count(*) FILTER (WHERE v.gate_out_at IS NOT NULL AND ${local('v.gate_out_at')})::int AS "out",
                round(avg(v.turn_time_min) FILTER (WHERE v.gate_out_at IS NOT NULL AND ${local('v.gate_out_at')}))::int AS avg_turn,
                count(*) FILTER (WHERE v.status = 'rejected' AND ${local('v.updated_at')})::int AS rejected,
                count(*) FILTER (WHERE v.status = 'in_yard')::int AS in_yard,
                count(*) FILTER (WHERE v.status IN ('pre_gate', 'troubled'))::int AS queue
           FROM truck_visits v JOIN facilities f ON f.id = v.facility_id WHERE v.facility_id = $1`,
        [facilityId],
      )
    ).rows[0];
    return {
      recent: r.rows.map((x) => ({ at: iso(x.at)!, kind: x.kind, plate: x.vehicle_plate, reference: x.reference, operationTypeName: x.op, detail: x.detail, overridden: x.overridden })),
      stats: { in: s.in, out: s.out, avgTurnMin: s.avg_turn, rejected: s.rejected, inYard: s.in_yard, queue: s.queue },
    };
  }

  /* ---------------------------------------------------------------- */
  /* Identificação no pré-gate                                         */
  /* ---------------------------------------------------------------- */

  /** QR do app (DOCKA:token), referência AG-… ou placa do cavalo → abre (ou retoma) a visita do caminhão. */
  async identify(facilityId: string, code: string, userId: string | null): Promise<string> {
    const raw = code.trim();
    const token = raw.toUpperCase().startsWith('DOCKA:') ? raw.slice(6) : raw;
    const plate = raw.toUpperCase().replace(/[\s-]/g, '');
    let method = 'manual';
    let r = await this.db.query(`SELECT a.id, a.status, a.facility_id FROM appointments a WHERE a.qr_token = $1`, [token]);
    if (r.rowCount) method = 'qr_scan';
    if (!r.rowCount && /^AG-/i.test(raw)) r = await this.db.query(`SELECT id, status, facility_id FROM appointments WHERE reference = $1`, [raw.toUpperCase()]);
    if (!r.rowCount && /^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(plate)) {
      // placa: o agendamento de hoje deste cavalo mais perto da hora atual
      r = await this.db.query(
        `SELECT a.id, a.status, a.facility_id FROM appointments a JOIN vehicles ve ON ve.id = a.vehicle_id JOIN time_slots s ON s.id = a.slot_id
          WHERE ve.plate = $1 AND a.facility_id = $2
            AND a.status IN ('requested', 'pending_release', 'confirmed', 'en_route', 'arrived', 'in_process')
            AND s.starts_at > now() - interval '1 day' AND s.starts_at < now() + interval '1 day'
          ORDER BY abs(extract(epoch FROM s.starts_at - now())) LIMIT 1`,
        [plate, facilityId],
      );
      if (r.rowCount) method = 'ocr';
    }
    const a = r.rows[0];
    if (!a) throw new AppError('gate.errors.noAppointment', HttpStatus.NOT_FOUND, { code: 'gate.errors.noAppointment' });
    if (a.facility_id !== facilityId) throw new AppError('gate.errors.otherFacility', HttpStatus.CONFLICT);
    const open = await this.db.query(`SELECT id FROM truck_visits WHERE appointment_id = $1 AND status IN ('pre_gate', 'in_yard', 'troubled')`, [a.id]);
    if (open.rowCount) return open.rows[0].id;
    if (!['requested', 'pending_release', 'confirmed', 'en_route', 'arrived'].includes(a.status)) {
      throw new AppError('gate.errors.appointmentStatus', HttpStatus.CONFLICT, undefined, { status: a.status });
    }
    const v = await this.db.query(
      `INSERT INTO truck_visits (tenant_id, facility_id, appointment_id, company_id, driver_id, vehicle_plate, trailer_plate, arrival_method, pre_gate_at, status, created_by)
       SELECT a.tenant_id, a.facility_id, a.id, a.company_id, a.driver_id, ve.plate, tr.plate, $2, now(), 'pre_gate', $3
         FROM appointments a LEFT JOIN vehicles ve ON ve.id = a.vehicle_id LEFT JOIN trailers tr ON tr.id = a.trailer_id
        WHERE a.id = $1 RETURNING id`,
      [a.id, method, userId],
    );
    await this.db.query(`UPDATE appointments SET status = 'arrived', arrived_at = now() WHERE id = $1 AND status <> 'arrived'`, [a.id]);
    return v.rows[0].id;
  }

  /* ---------------------------------------------------------------- */
  /* Visita e checagens                                                */
  /* ---------------------------------------------------------------- */

  async row(id: string) {
    const r = await this.db.query(`${VISIT} WHERE v.id = $1`, [id]);
    return r.rows[0] as Record<string, any> | undefined;
  }

  /** Itens com o que conferir nesta passagem: entra carregado (entrega) ou sai carregado (retirada). */
  private async gateItems(visit: Record<string, any>, stage: GateStage | null): Promise<GateItem[]> {
    const r = await this.db.query(
      `SELECT i.*, y.seal_number AS yard_seal
         FROM appointment_items i
         LEFT JOIN LATERAL (SELECT seal_number FROM yard_inventory y WHERE y.container_number = i.container_number AND y.facility_id = $2 AND y.departed_at IS NULL LIMIT 1) y ON true
        WHERE i.appointment_id = $1 ORDER BY i.container_number NULLS LAST, i.id`,
      [visit.appointment_id, visit.facility_id],
    );
    const dir = visit.op_direction as string;
    return r.rows.map((x) => {
      const isBox = x.item_kind === 'container' || x.item_kind === 'empty_container';
      const read = isBox && ((stage === 'in' && dir !== 'out') || (stage === 'out' && dir !== 'in'));
      return {
        itemId: x.id,
        itemKind: x.item_kind,
        containerNumber: x.container_number,
        isoType: x.iso_type,
        bookingNumber: x.booking_number,
        description: x.cargo_description,
        sealExpected: stage === 'out' ? x.yard_seal ?? null : x.seal_expected,
        vgmKg: x.vgm_kg === null ? null : Number(x.vgm_kg),
        read,
        weigh: read && stage === 'in' && visit.op_code === 'EXP_FULL',
      };
    });
  }

  /**
   * Tudo o que o operador precisa ver na pista: as checagens do agendamento (motorista, veículo, bloqueios, carga),
   * agora na hora real (pontualidade e janela do navio), mais a conferência física (contêiner, lacre, avarias, VGM).
   */
  async evaluate(visitId: string, laneId: string | null, input: GateInput['items'], canOverride: boolean): Promise<GateVisit> {
    const v = await this.row(visitId);
    if (!v) throw visitNotFound();
    const lane = laneId ? await this.lane(laneId) : null;
    const stage: GateStage | null = ['pre_gate', 'troubled'].includes(v.status) ? 'in' : v.status === 'in_yard' ? 'out' : null;
    const items = await this.gateItems(v, stage);
    const checks: AppointmentCheck[] = [];
    const add = (key: string, level: AppointmentCheck['level'], values?: AppointmentCheck['values']) => checks.push({ key, level, values });

    if (lane) {
      if (lane.facility_id !== v.facility_id) add('gate.lane.otherFacility', 'error');
      else if (lane.status !== 'available') add('gate.lane.closed', 'error', { lane: lane.name });
      else if (stage && lane.direction !== stage) add(stage === 'in' ? 'gate.lane.needEntry' : 'gate.lane.needExit', 'error', { lane: lane.name });
    }
    if (!stage) add(`gate.visit.${v.status}`, 'error');

    const tol = (await this.db.query(`SELECT * FROM gate_settings($1)`, [v.facility_id])).rows[0];
    const now = Date.now();
    let destination: string | null = null;

    if (stage === 'in') {
      // pontualidade
      const early = minutes(Date.parse(v.starts_at) - now);
      const late = minutes(now - Date.parse(v.ends_at));
      if (early > tol.early_min) add('gate.time.tooEarly', 'error', { min: early, tol: tol.early_min });
      else if (early > 0) add('gate.time.early', 'warn', { min: early });
      else if (late > tol.late_min) add('gate.time.tooLate', 'error', { min: late, tol: tol.late_min });
      else if (late > 0) add('gate.time.late', 'warn', { min: late });
      else add('gate.time.onTime', 'ok');

      // o mesmo do agendamento (motorista, veículo, bloqueios, carga), sem a vaga da janela
      const ar = await this.appts.row(v.appointment_id);
      const ai = await this.appts.items(v.appointment_id);
      try {
        const ev = await this.appts.evaluate(this.appts.draftOf(ar!, ai, v.slot_id), v.appointment_id);
        for (const c of ev.result.checks) {
          if (c.key.startsWith('slot.') || c.key.startsWith('vessel.')) continue;
          // na retirada, carga bloqueada não sai: vira erro no gate
          if (c.key.startsWith('hold.') && v.op_direction !== 'in') checks.push({ ...c, level: 'error' });
          else checks.push(c);
        }
        // janela do navio na hora real da chegada (respeita o "override cutoff" do booking)
        if (ev.result.vesselVisitId && ev.result.vesselKind) {
          const b = ev.result.booking ? (await this.db.query(`SELECT override_cutoff FROM bookings WHERE id = $1`, [ev.result.booking.id])).rows[0] : null;
          const chk = (await this.db.query(`SELECT vessel_gate_check($1, $2, $3, now(), $4) AS r`, [ev.result.vesselVisitId, ev.result.lineId, ev.result.vesselKind, Boolean(b?.override_cutoff)])).rows[0].r;
          const vv = (await this.db.query(`SELECT visit_ref || ' ' || s.name AS label FROM vessel_visits v JOIN vessels s ON s.id = v.vessel_id WHERE v.id = $1`, [ev.result.vesselVisitId])).rows[0];
          if (chk) add(`appointments.checks.vessel.${chk}`, 'error', { vessel: vv.label });
          else add('appointments.checks.vessel.ok', 'ok', { vessel: vv.label });
        }
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        add('gate.appointmentInvalid', 'error');
      }
      destination = await this.destination(v, items);
    }

    // terminal de veículos: a cegonha só sai com os VINs conferidos e o handover assinado
    if (stage === 'out') await roroGateOutChecks(this.db, v as { facility_id: string; appointment_id: string; op_code: string }, add);

    if (stage === 'out' && v.op_direction !== 'in') {
      // carga bloqueada não sai
      const boxes = items.map((i) => i.containerNumber).filter((x): x is string => Boolean(x));
      if (boxes.length) {
        const h = await this.db.query(`SELECT * FROM container_holds($1, $2)`, [v.facility_id, boxes]);
        for (const x of h.rows) add(`appointments.checks.hold.${x.hold_type}`, 'error', { container: x.container_number, ref: x.external_ref ?? '' });
      }
    }

    // conferência física de cada contêiner que passa carregado
    for (const it of items.filter((i) => i.read)) {
      const inp = input.find((x) => x.itemId === it.itemId);
      const read = inp?.containerRead ?? null;
      const label = it.containerNumber ?? it.bookingNumber ?? '—';
      if (!read) add('gate.container.toRead', 'info', { expected: label });
      else if (!isContainerNumber(read)) add('gate.container.invalid', 'error', { read });
      else if (it.containerNumber && read !== it.containerNumber) add('gate.container.mismatch', 'error', { read, expected: it.containerNumber });
      else add('gate.container.ok', 'ok', { container: read });

      const seal = inp?.sealRead ?? null;
      if (it.sealExpected) {
        if (!seal) add('gate.seal.missing', 'warn', { expected: it.sealExpected });
        else if (seal !== it.sealExpected) add('gate.seal.mismatch', 'error', { read: seal, expected: it.sealExpected });
        else add('gate.seal.ok', 'ok', { seal });
      } else if (seal) add('gate.seal.read', 'ok', { seal });

      if (inp?.damages.length) add('gate.damage.found', 'warn', { container: read ?? label, parts: inp.damages.join(',') });

      if (it.weigh) {
        const scale = inp?.scaleKg ?? null;
        if (it.vgmKg === null) add('gate.vgm.missing', 'warn', { container: label });
        else if (scale === null) add('gate.vgm.toWeigh', 'info', { vgm: it.vgmKg });
        else {
          const diff = Math.abs(scale - it.vgmKg);
          const pct = (diff / it.vgmKg) * 100;
          if (pct > Number(tol.vgm_pct)) add('gate.vgm.diverges', 'error', { scale, vgm: it.vgmKg, diff: Math.round(diff), tol: Number(tol.vgm_pct) });
          else add('gate.vgm.ok', 'ok', { scale, vgm: it.vgmKg });
        }
      }
    }
    if (items.some((i) => i.read) && !input.some((i) => i.damages.length)) add('gate.damage.none', 'ok');

    const errors = checks.some((c) => c.level === 'error');
    const warns = checks.some((c) => c.level === 'warn');
    const verdict: GateVerdict = errors ? 'blocked' : warns ? 'warning' : 'ok';
    const doc = v.id_document_type === 'CPF' && v.cpf ? `CPF ${String(v.cpf).replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4')}` : v.id_document_number ? `${v.id_document_type} ${v.id_document_number}` : null;
    return {
      visitId: v.id,
      appointmentId: v.appointment_id,
      reference: v.reference,
      visitStatus: v.status,
      appointmentStatus: v.appt_status,
      stage,
      plate: v.vehicle_plate,
      trailerPlate: v.trailer_plate,
      operationTypeCode: v.op_code,
      operationTypeName: v.op_name,
      direction: v.op_direction,
      companyName: v.company_name,
      driverName: v.driver_name,
      driverDocument: doc,
      method: v.arrival_method,
      startsAt: iso(v.starts_at)!,
      endsAt: iso(v.ends_at)!,
      preGateAt: iso(v.pre_gate_at),
      gateInAt: iso(v.gate_in_at),
      counterType: v.counter_type,
      counterReason: v.counter_reason,
      items,
      checks,
      verdict,
      destination,
      canOverride,
      driverApp: !!v.driver_user_id,
      calledAt: iso(v.called_at),
      calledLane: v.called_lane_name ?? null,
    };
  }

  /**
   * Chama o motorista pelo app para uma pista de entrada: aviso no celular ("dirija-se ao Gate 2").
   * Só para quem está no pré-gate e usa o app.
   */
  async call(visitId: string, laneId: string, userId: string | null): Promise<void> {
    const v = await this.row(visitId);
    if (!v) throw new AppError('gate.errors.visitNotFound', HttpStatus.NOT_FOUND);
    if (!['pre_gate', 'troubled'].includes(v.status)) throw new AppError('gate.errors.notInQueue', HttpStatus.CONFLICT);
    if (!v.driver_user_id) throw new AppError('gate.errors.noApp', HttpStatus.CONFLICT);
    const lane = await this.lane(laneId);
    if (lane.facility_id !== v.facility_id || lane.direction !== 'in') throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { laneId: 'catalog.invalidRef' });
    await this.db.query(`UPDATE truck_visits SET called_at = now(), called_lane_id = $2, called_by = $3 WHERE id = $1`, [visitId, laneId, userId]);
    await this.db.query(
      `INSERT INTO notifications (tenant_id, user_id, channel, template_code, payload, locale)
       SELECT a.tenant_id, d.user_id, 'push', 'go_to_gate',
              jsonb_build_object('ref', a.reference, 'appointmentId', a.id, 'gate', $2::text), d.locale
         FROM truck_visits v JOIN appointments a ON a.id = v.appointment_id JOIN drivers d ON d.id = v.driver_id
        WHERE v.id = $1 AND d.user_id IS NOT NULL`,
      [visitId, lane.name],
    );
  }

  /** Para onde o motorista vai depois do gate: a posição do contêiner no pátio ou o bloco da operação. */
  private async destination(v: Record<string, any>, items: GateItem[]): Promise<string | null> {
    const boxes = items.map((i) => i.containerNumber).filter(Boolean);
    if (boxes.length && v.op_direction !== 'in') {
      const r = await this.db.query(
        `SELECT fa.name || COALESCE(' · ' || su.code, '') AS place FROM yard_inventory y
           LEFT JOIN storage_units su ON su.id = y.storage_unit_id LEFT JOIN facility_areas fa ON fa.id = su.area_id
          WHERE y.facility_id = $1 AND y.container_number = ANY($2) AND y.departed_at IS NULL AND su.id IS NOT NULL LIMIT 1`,
        [v.facility_id, boxes],
      );
      if (r.rowCount) return r.rows[0].place;
    }
    // carga solta e CFS: vai para o armazém
    if (/^(CFS|BREAKBULK)/.test(v.op_code)) {
      const w = await this.db.query(`SELECT name FROM facility_areas WHERE facility_id = $1 AND area_type = 'warehouse' AND status = 'available' ORDER BY code LIMIT 1`, [v.facility_id]);
      if (w.rowCount) return w.rows[0].name;
    }
    // importação/exportação: só um bloco daquela operação; sem bloco certo, sem instrução (melhor que mandar ao lugar errado)
    const want = v.op_code.startsWith('EXP') ? '%export%' : v.op_code.startsWith('IMP') ? '%import%' : '%';
    const r = await this.db.query(
      `SELECT name FROM facility_areas WHERE facility_id = $1 AND area_type = 'yard_block' AND status = 'available' AND lower(name) LIKE $2
        ORDER BY code LIMIT 1`,
      [v.facility_id, want],
    );
    return r.rows[0]?.name ?? null;
  }

  /* ---------------------------------------------------------------- */
  /* Passagens                                                         */
  /* ---------------------------------------------------------------- */

  private async eir(facilityId: string, txId: string, direction: GateStage, data: Record<string, unknown>) {
    // terminal sem numeração de documentos ainda (criado antes da 006 ou pelo seed): cria a padrão
    await this.db.query(
      `SELECT seed_facility_sequences(NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1)
        WHERE NOT EXISTS (SELECT 1 FROM document_sequences WHERE facility_id = $1 AND doc_type = 'eir')`,
      [facilityId],
    );
    const n = (await this.db.query(`SELECT next_document_number(NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, 'eir') AS n`, [facilityId])).rows[0].n as string;
    await this.db.query(
      `INSERT INTO eir_documents (tenant_id, gate_transaction_id, eir_number, direction, data) VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2, $3, $4)`,
      [txId, n, direction, JSON.stringify(data)],
    );
    return n;
  }

  /** Grava a passagem (entrada ou saída): transações por item, EIR, avarias, pátio, visita e agendamento. */
  async pass(visit: GateVisit, lane: Lane, input: GateInput, userId: string | null, overridden: boolean): Promise<string[]> {
    const v = (await this.row(visit.visitId))!;
    const stage = visit.stage!;
    const eirs: string[] = [];
    const result = overridden || visit.verdict !== 'ok' ? 'warning' : 'ok';
    for (const it of visit.items) {
      const inp = input.items.find((x) => x.itemId === it.itemId);
      const container = (it.read ? inp?.containerRead : null) ?? (it.read ? it.containerNumber : null);
      const seal = it.read ? inp?.sealRead ?? null : null;
      const damages = it.read ? inp?.damages ?? [] : [];
      const tx = await this.db.query(
        `INSERT INTO gate_transactions (tenant_id, truck_visit_id, appointment_item_id, stage, counter_type, container_number, seal_read, seal_ok,
                                        damage_notes, damages, scale_weight_kg, vgm_kg, result, lane_id, processed_by, overridden)
         VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2, $3, 'standard', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`,
        [visit.visitId, it.itemId, stage === 'in' ? 'gate_in' : 'gate_out', container, seal, it.sealExpected ? seal === it.sealExpected : null,
          damages.length ? damages.join(', ') : null, damages, it.weigh ? inp?.scaleKg ?? null : null, it.weigh ? it.vgmKg : null, result, lane.id, userId, overridden],
      );
      if (container) {
        eirs.push(
          await this.eir(v.facility_id, tx.rows[0].id, stage, {
            container, iso: it.isoType, seal, damages, plate: v.vehicle_plate, trailer: v.trailer_plate, driver: v.driver_name,
            carrier: v.company_name, reference: v.reference, lane: lane.name, scaleKg: it.weigh ? inp?.scaleKg ?? null : null, at: new Date().toISOString(),
          }),
        );
        for (const part of damages) {
          await this.db.query(
            `INSERT INTO damage_reports (tenant_id, entity_type, container_number, truck_visit_id, location_on_unit, damage_type, severity, reported_by)
             VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, 'container', $1, $2, $3, 'gate_inspection', 'minor', $4)`,
            [container, visit.visitId, part, userId],
          );
        }
        // pátio
        if (stage === 'in' && (visit.operationTypeCode === 'EXP_FULL' || visit.operationTypeCode === 'EMPTY_RETURN')) {
          const full = visit.operationTypeCode === 'EXP_FULL';
          await this.db.query(
            `INSERT INTO yard_inventory (tenant_id, facility_id, container_number, iso_type, is_full, status, vessel_visit_id, seal_number, vgm_kg, in_truck_visit_id, arrived_at)
             SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1::uuid, $2::varchar, i.iso_type, $3::boolean, $4::text, i.vessel_visit_id, $5::text, $6::numeric, $7::uuid, now()
               FROM appointment_items i WHERE i.id = $8
                AND NOT EXISTS (SELECT 1 FROM yard_inventory y WHERE y.container_number = $2::varchar AND y.facility_id = $1::uuid AND y.departed_at IS NULL)`,
            [v.facility_id, container, full, full ? 'export_full' : 'empty_available', seal, it.weigh ? inp?.scaleKg ?? it.vgmKg : null, visit.visitId, it.itemId],
          );
        }
        if (stage === 'out' && visit.direction !== 'in') {
          await this.db.query(
            `UPDATE yard_inventory SET departed_at = now(), out_truck_visit_id = $3 WHERE facility_id = $1 AND container_number = $2 AND departed_at IS NULL`,
            [v.facility_id, container, visit.visitId],
          );
          // vazio escolhido no gate: grava no agendamento
          if (!it.containerNumber) await this.db.query(`UPDATE appointment_items SET container_number = $2 WHERE id = $1`, [it.itemId, container]);
        }
      }
    }
    if (stage === 'in') {
      await this.db.query(
        `UPDATE truck_visits SET status = 'in_yard', gate_in_at = now(), gate_in_lane_id = $2, override_reason = $3, override_by = $4,
                counter_type = NULL, counter_reason = NULL WHERE id = $1`,
        [visit.visitId, lane.id, overridden ? input.override!.reason : null, overridden ? userId : null],
      );
      await this.db.query(`UPDATE appointments SET status = 'in_process' WHERE id = $1`, [visit.appointmentId]);
      await this.appts.notify(visit.appointmentId, 'gate_in', { destino: visit.destination ?? '—' });
    } else {
      await this.db.query(`UPDATE truck_visits SET status = 'completed', gate_out_at = now(), gate_out_lane_id = $2 WHERE id = $1`, [visit.visitId, lane.id]);
      await roroGateOut(this.db, v as { facility_id: string; appointment_id: string; op_code: string; reference: string; vehicle_plate: string | null });
      await this.db.query(`UPDATE appointments SET status = 'completed', completed_at = now() WHERE id = $1`, [visit.appointmentId]);
    }
    return eirs;
  }

  async counter(visitId: string, counterType: string, reason: string) {
    await this.db.query(`UPDATE truck_visits SET status = 'troubled', counter_type = $2, counter_reason = $3 WHERE id = $1`, [visitId, counterType, reason]);
  }

  async reject(visit: GateVisit, reason: string) {
    await this.db.query(`UPDATE truck_visits SET status = 'rejected', reject_reason = $2 WHERE id = $1`, [visit.visitId, reason]);
    await this.db.query(`UPDATE appointments SET status = 'rejected', cancel_reason = $2 WHERE id = $1 AND status IN ('arrived', 'confirmed', 'pending_release', 'en_route', 'requested')`, [visit.appointmentId, reason]);
    await this.appts.notify(visit.appointmentId, 'gate_reject', { motivo: reason });
  }
}
