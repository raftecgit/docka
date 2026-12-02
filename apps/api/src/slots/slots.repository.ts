import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type {
  ConstraintInput,
  SlotAppointment,
  SlotCell,
  SlotConstraint,
  SlotDay,
  SlotTemplate,
  SlotType,
  SlotVessel,
  SyncResult,
  TemplateInput,
} from '@docka/shared';
import { AppError } from '../common/errors';

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const hhmm = (v: string) => (v === '24:00:00' ? '24:00' : v.slice(0, 5));
const ymd = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : null);

export const slotNotFound = () => new AppError('slots.errors.notFound', HttpStatus.NOT_FOUND);

/** Ordem das colunas na grade: as operações mais comuns primeiro, como no protótipo. */
const TYPE_ORDER = `CASE o.code WHEN 'IMP_FULL' THEN 1 WHEN 'EXP_FULL' THEN 2 WHEN 'EMPTY_PICKUP' THEN 3 WHEN 'EMPTY_RETURN' THEN 4
                    WHEN 'BREAKBULK_IN' THEN 5 WHEN 'BREAKBULK_OUT' THEN 6 WHEN 'CFS_STUFF' THEN 7 WHEN 'CFS_UNSTUFF' THEN 8 ELSE 50 END, o.name`;
/** Agendamentos que ocupam vaga. */
const ACTIVE = `a.status NOT IN ('cancelled', 'rejected')`;
/** Agendamentos a avisar (ainda vão acontecer). */
const PENDING = `a.status IN ('requested', 'pending_release', 'confirmed', 'en_route')`;

function toCell(r: Record<string, any>): SlotCell {
  return {
    id: r.id,
    operationTypeId: r.operation_type_id,
    startsAt: iso(r.starts_at)!,
    endsAt: iso(r.ends_at)!,
    capacity: r.capacity,
    effectiveCapacity: r.effective_capacity,
    booked: r.booked,
    free: r.free,
    priorityReserved: r.priority_reserved,
    status: r.status,
    isClosed: r.is_closed,
    closedReason: r.closed_reason,
    closureReason: r.closure_reason,
    reducedTo: r.reduced_to,
    capacityOverride: r.capacity_override,
    templateCapacity: r.template_capacity ?? null,
    past: r.past,
  };
}

function toTemplate(r: Record<string, any>): SlotTemplate {
  return {
    id: r.id,
    facilityId: r.facility_id,
    operationTypeId: r.operation_type_id,
    operationTypeName: r.operation_type_name,
    operationTypeCode: r.operation_type_code,
    weekdays: r.weekdays,
    startTime: hhmm(r.start_time),
    endTime: hhmm(r.end_time),
    slotMinutes: r.slot_minutes,
    capacity: r.capacity,
    priorityReserved: r.priority_reserved,
    validFrom: ymd(r.valid_from)!,
    validTo: ymd(r.valid_to),
    active: r.active,
    notes: r.notes,
  };
}

const SLOT_SELECT = `
  SELECT v.*, upper(v.period) AS ends_at, upper(v.period) <= now() AS past, t.capacity AS template_capacity
    FROM v_time_slots v LEFT JOIN slot_templates t ON t.id = v.template_id`;

export class SlotsRepository {
  constructor(private readonly db: PoolClient) {}

  private async facility(id: string): Promise<{ timezone: string; name: string }> {
    const r = await this.db.query(`SELECT timezone, name FROM facilities WHERE id = $1`, [id]);
    if (!r.rowCount) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { facilityId: 'catalog.invalidRef' });
    return r.rows[0];
  }

  /** Acerta as janelas de hoje até +30 dias ao modelo semanal. */
  async syncAhead(facilityId: string): Promise<SyncResult> {
    const r = await this.db.query(
      `SELECT s.* FROM facilities f, LATERAL sync_time_slots(f.id, (now() AT TIME ZONE f.timezone)::date, (now() AT TIME ZONE f.timezone)::date + 30) s
        WHERE f.id = $1`,
      [facilityId],
    );
    return r.rows[0] ?? { created: 0, updated: 0, removed: 0 };
  }

  /* ---------------------------------------------------------------- */
  /* Dia                                                               */
  /* ---------------------------------------------------------------- */

  async day(facilityId: string, date: string): Promise<SlotDay> {
    const { timezone } = await this.facility(facilityId);
    // gera as janelas do dia se o modelo pedir (não faz nada em dias passados)
    await this.db.query(`SELECT sync_time_slots($1, $2::date, $2::date)`, [facilityId, date]);
    const b = (await this.db.query(`SELECT ($1::date)::timestamp AT TIME ZONE $2 AS s, ($1::date + 1)::timestamp AT TIME ZONE $2 AS e`, [date, timezone])).rows[0];
    const [slots, types, constraints, vessels, hasTpl] = await Promise.all([
      this.db.query(`${SLOT_SELECT} WHERE v.facility_id = $1 AND v.starts_at >= $2 AND v.starts_at < $3 ORDER BY v.starts_at`, [facilityId, b.s, b.e]),
      this.db.query(
        `SELECT o.id, o.code, o.name, o.direction, o.cargo_kind FROM operation_types o
          WHERE o.id IN (SELECT operation_type_id FROM time_slots WHERE facility_id = $1 AND starts_at >= $2 AND starts_at < $3)
          ORDER BY ${TYPE_ORDER}`,
        [facilityId, b.s, b.e],
      ),
      this.constraints(facilityId, b.s, b.e),
      this.vessels(facilityId, b.s, b.e),
      this.db.query(`SELECT 1 FROM slot_templates WHERE facility_id = $1 AND active LIMIT 1`, [facilityId]),
    ]);
    const cells = slots.rows.map(toCell);
    const totals = { capacity: 0, booked: 0, free: 0, closed: 0, slots: cells.length };
    for (const c of cells) {
      totals.booked += c.booked;
      if (c.isClosed) totals.closed++;
      else {
        totals.capacity += c.effectiveCapacity;
        totals.free += c.free;
      }
    }
    return {
      facilityId,
      date,
      timezone,
      types: types.rows.map((r): SlotType => ({ id: r.id, code: r.code, name: r.name, direction: r.direction, cargoKind: r.cargo_kind })),
      slots: cells,
      constraints,
      vessels,
      totals,
      hasTemplates: Boolean(hasTpl.rowCount),
    };
  }

  async constraints(facilityId: string, from: Date | string, to: Date | string): Promise<SlotConstraint[]> {
    const r = await this.db.query(
      `SELECT c.*, lower(c.period) AS starts_at, upper(c.period) AS ends_at, o.name AS operation_type_name,
              COALESCE(co.trade_name, co.legal_name) AS company_name, u.name AS created_by_name
         FROM capacity_constraints c
         LEFT JOIN operation_types o ON o.id = c.operation_type_id
         LEFT JOIN companies co ON co.id = c.company_id
         LEFT JOIN users u ON u.id = c.created_by
        WHERE c.facility_id = $1 AND c.cancelled_at IS NULL AND c.period && tstzrange($2, $3)
        ORDER BY lower(c.period)`,
      [facilityId, from, to],
    );
    return r.rows.map((x) => ({
      id: x.id,
      constraintType: x.constraint_type,
      operationTypeId: x.operation_type_id,
      operationTypeName: x.operation_type_name,
      companyId: x.company_id,
      companyName: x.company_name,
      startsAt: iso(x.starts_at)!,
      endsAt: iso(x.ends_at)!,
      value: x.value,
      reason: x.reason,
      createdByName: x.created_by_name,
    }));
  }

  /** Navios com recebimento aberto no dia ou com algum marco (abertura, cutoff, entrega) no dia. */
  async vessels(facilityId: string, from: Date | string, to: Date | string): Promise<SlotVessel[]> {
    const r = await this.db.query(
      `SELECT v.id, v.visit_ref, s.name AS vessel_name, v.phase, v.is_locked, v.begin_receive_at, v.dry_cutoff_at,
              COALESCE(v.reefer_cutoff_at, v.dry_cutoff_at) AS reefer_cutoff_at, v.hazard_cutoff_at, v.empty_pickup_at, v.begin_delivery_at,
              vessel_gate_check(v.id, NULL, 'export_dry') IS NULL AS receiving_open
         FROM vessel_visits v JOIN vessels s ON s.id = v.vessel_id
        WHERE v.facility_id = $1 AND v.phase NOT IN ('canceled', 'archived', 'closed')
          AND ( (v.begin_receive_at < $3 AND COALESCE(v.dry_cutoff_at, 'infinity') >= $2 AND v.phase NOT IN ('complete', 'departed'))
             OR v.begin_receive_at  >= $2 AND v.begin_receive_at  < $3
             OR v.dry_cutoff_at     >= $2 AND v.dry_cutoff_at     < $3
             OR v.reefer_cutoff_at  >= $2 AND v.reefer_cutoff_at  < $3
             OR v.hazard_cutoff_at  >= $2 AND v.hazard_cutoff_at  < $3
             OR v.empty_pickup_at   >= $2 AND v.empty_pickup_at   < $3
             OR v.begin_delivery_at >= $2 AND v.begin_delivery_at < $3 )
        ORDER BY COALESCE(v.dry_cutoff_at, v.begin_delivery_at, v.eta)`,
      [facilityId, from, to],
    );
    const s = new Date(from).getTime();
    const e = new Date(to).getTime();
    const inDay = (v: unknown) => v && new Date(v as string).getTime() >= s && new Date(v as string).getTime() < e;
    return r.rows.map((x) => {
      const events: SlotVessel['events'] = [];
      const add = (kind: SlotVessel['events'][number]['kind'], v: unknown) => inDay(v) && events.push({ kind, at: iso(v)! });
      add('beginReceive', x.begin_receive_at);
      add('dryCutoff', x.dry_cutoff_at);
      if (iso(x.reefer_cutoff_at) !== iso(x.dry_cutoff_at)) add('reeferCutoff', x.reefer_cutoff_at);
      add('hazardCutoff', x.hazard_cutoff_at);
      add('emptyPickup', x.empty_pickup_at);
      add('beginDelivery', x.begin_delivery_at);
      events.sort((a, z) => a.at.localeCompare(z.at));
      return {
        id: x.id,
        visitRef: x.visit_ref,
        vesselName: x.vessel_name,
        phase: x.phase,
        isLocked: x.is_locked,
        receivingOpen: x.receiving_open,
        beginReceiveAt: iso(x.begin_receive_at),
        dryCutoffAt: iso(x.dry_cutoff_at),
        reeferCutoffAt: iso(x.reefer_cutoff_at),
        beginDeliveryAt: iso(x.begin_delivery_at),
        events,
      };
    });
  }

  /* ---------------------------------------------------------------- */
  /* Uma janela                                                        */
  /* ---------------------------------------------------------------- */

  async slot(id: string): Promise<SlotCell> {
    const r = await this.db.query(`${SLOT_SELECT} WHERE v.id = $1`, [id]);
    if (!r.rowCount) throw slotNotFound();
    return toCell(r.rows[0]);
  }

  async appointments(slotId: string): Promise<SlotAppointment[]> {
    const r = await this.db.query(
      `SELECT a.id, a.reference, a.status, a.is_priority, a.eta, COALESCE(c.trade_name, c.legal_name) AS company_name,
              ve.plate, d.full_name AS driver_name,
              (SELECT string_agg(COALESCE(i.container_number, i.cargo_description), ', ' ORDER BY i.container_number, i.cargo_description)
                 FROM appointment_items i WHERE i.appointment_id = a.id) AS units
         FROM appointments a
         JOIN companies c ON c.id = a.company_id
         LEFT JOIN vehicles ve ON ve.id = a.vehicle_id
         LEFT JOIN drivers d ON d.id = a.driver_id
        WHERE a.slot_id = $1
        ORDER BY (${ACTIVE}) DESC, a.is_priority DESC, a.eta NULLS LAST, a.reference`,
      [slotId],
    );
    return r.rows.map((x) => ({
      id: x.id,
      reference: x.reference,
      status: x.status,
      isPriority: x.is_priority,
      companyName: x.company_name,
      plate: x.plate,
      driverName: x.driver_name,
      units: x.units,
      eta: iso(x.eta),
    }));
  }

  private assertOpenForChange(s: SlotCell) {
    if (s.past) throw new AppError('slots.errors.past', HttpStatus.CONFLICT);
  }

  async setCapacity(id: string, capacity: number, priority: number | undefined) {
    const s = await this.slot(id);
    this.assertOpenForChange(s);
    if (capacity < s.booked) throw new AppError('slots.errors.belowBooked', HttpStatus.CONFLICT, { capacity: 'slots.errors.belowBooked' }, { booked: s.booked });
    await this.db.query(
      `UPDATE time_slots SET capacity = $2, priority_reserved = COALESCE($3, LEAST(priority_reserved, $2)), capacity_override = true WHERE id = $1`,
      [id, capacity, priority ?? null],
    );
  }

  /** Volta a janela ao que o modelo semanal pede. */
  async resetCapacity(id: string) {
    const s = await this.slot(id);
    this.assertOpenForChange(s);
    const r = await this.db.query(
      `UPDATE time_slots x SET capacity_override = false FROM facilities f WHERE x.id = $1 AND f.id = x.facility_id
       RETURNING x.facility_id, (x.starts_at AT TIME ZONE f.timezone)::date AS day`,
      [id],
    );
    const { facility_id, day } = r.rows[0];
    await this.db.query(`SELECT sync_time_slots($1, $2::date, $2::date)`, [facility_id, ymd(day)]);
  }

  async close(id: string, reason: string, userId: string | null) {
    const s = await this.slot(id);
    this.assertOpenForChange(s);
    await this.db.query(`UPDATE time_slots SET status = 'closed', closed_reason = $2, closed_by = $3, closed_at = now() WHERE id = $1`, [id, reason, userId]);
  }

  async reopen(id: string) {
    const s = await this.slot(id);
    this.assertOpenForChange(s);
    await this.db.query(`UPDATE time_slots SET status = 'open', closed_reason = NULL, closed_by = NULL, closed_at = NULL WHERE id = $1`, [id]);
  }

  /**
   * Avisa as transportadoras com agendamento ainda por acontecer nas janelas dadas.
   * Vai para a fila de notificações (no app), um aviso por usuário da transportadora, no idioma dele.
   */
  async notify(slotIds: string[], message: string): Promise<{ companies: number; users: number }> {
    if (!slotIds.length) return { companies: 0, users: 0 };
    const companies = await this.db.query(
      `SELECT count(DISTINCT a.company_id)::int AS n FROM appointments a WHERE a.slot_id = ANY($1::uuid[]) AND ${PENDING}`,
      [slotIds],
    );
    const r = await this.db.query(
      `INSERT INTO notifications (tenant_id, user_id, channel, template_code, payload, locale)
       SELECT DISTINCT ON (u.id) u.tenant_id, u.id, 'in_app', 'slot_notice',
              jsonb_build_object(
                'janela', to_char(lower(s.period) AT TIME ZONE f.timezone, 'DD/MM HH24:MI') || '–' || to_char(upper(s.period) AT TIME ZONE f.timezone, 'HH24:MI'),
                'terminal', f.name, 'mensagem', $2::text, 'slotId', s.id,
                'appointments', (SELECT jsonb_agg(a2.reference ORDER BY a2.reference) FROM appointments a2
                                  WHERE a2.slot_id = s.id AND a2.company_id = u.company_id AND a2.status IN ('requested', 'pending_release', 'confirmed', 'en_route'))),
              u.locale
         FROM appointments a
         JOIN time_slots s ON s.id = a.slot_id
         JOIN facilities f ON f.id = s.facility_id
         JOIN users u ON u.company_id = a.company_id AND u.status = 'active' AND u.deleted_at IS NULL
        WHERE a.slot_id = ANY($1::uuid[]) AND ${PENDING}
        ORDER BY u.id, s.starts_at`,
      [slotIds, message],
    );
    return { companies: companies.rows[0].n, users: r.rowCount ?? 0 };
  }

  /* ---------------------------------------------------------------- */
  /* Restrições                                                        */
  /* ---------------------------------------------------------------- */

  async createConstraint(c: ConstraintInput, userId: string | null) {
    await this.facility(c.facilityId);
    const fields: Record<string, string> = {};
    if (c.operationTypeId && !(await this.db.query(`SELECT 1 FROM operation_types WHERE id = $1`, [c.operationTypeId])).rowCount)
      fields.operationTypeId = 'catalog.invalidRef';
    if (c.companyId && !(await this.db.query(`SELECT 1 FROM companies WHERE id = $1 AND company_type = 'trucking'`, [c.companyId])).rowCount)
      fields.companyId = 'catalog.invalidRef';
    if (Object.keys(fields).length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, fields);
    const r = await this.db.query(
      `INSERT INTO capacity_constraints (tenant_id, facility_id, operation_type_id, company_id, period, constraint_type, value, reason, notify_affected, created_by)
       VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2, $3, tstzrange($4, $5), $6, $7, $8, $9, $10) RETURNING id`,
      [c.facilityId, c.operationTypeId, c.companyId, c.startsAt, c.endsAt, c.constraintType, c.constraintType === 'closure' ? null : c.value, c.reason, c.notifyAffected, userId],
    );
    const id = r.rows[0].id as string;
    // janelas atingidas e quantas ficam com mais agendados que a nova capacidade
    const hit = await this.db.query(
      `SELECT id, booked > effective_capacity AS over FROM v_time_slots WHERE $1 = ANY(constraint_ids)`,
      [id],
    );
    let notified = { companies: 0, users: 0 };
    if (c.notifyAffected && c.constraintType !== 'company_quota') notified = await this.notify(hit.rows.map((x) => x.id), c.reason);
    // no fechamento todas ficam "acima" por definição; o aviso só faz sentido na redução
    const overbooked = c.constraintType === 'capacity_reduction' ? hit.rows.filter((x) => x.over).length : 0;
    return { id, affectedSlots: hit.rowCount ?? 0, overbooked, notified };
  }

  async cancelConstraint(id: string, userId: string | null) {
    const r = await this.db.query(`UPDATE capacity_constraints SET cancelled_at = now(), cancelled_by = $2 WHERE id = $1 AND cancelled_at IS NULL`, [id, userId]);
    if (!r.rowCount) throw new AppError('slots.errors.constraintNotFound', HttpStatus.NOT_FOUND);
  }

  /* ---------------------------------------------------------------- */
  /* Modelo semanal                                                    */
  /* ---------------------------------------------------------------- */

  async templates(facilityId: string): Promise<SlotTemplate[]> {
    const r = await this.db.query(
      `SELECT t.*, o.name AS operation_type_name, o.code AS operation_type_code
         FROM slot_templates t JOIN operation_types o ON o.id = t.operation_type_id
        WHERE t.facility_id = $1
        ORDER BY t.active DESC, ${TYPE_ORDER}, t.weekdays, t.start_time`,
      [facilityId],
    );
    return r.rows.map(toTemplate);
  }

  async template(id: string): Promise<SlotTemplate> {
    const r = await this.db.query(
      `SELECT t.*, o.name AS operation_type_name, o.code AS operation_type_code
         FROM slot_templates t JOIN operation_types o ON o.id = t.operation_type_id WHERE t.id = $1`,
      [id],
    );
    if (!r.rowCount) throw new AppError('slots.errors.templateNotFound', HttpStatus.NOT_FOUND);
    return toTemplate(r.rows[0]);
  }

  /** Dois modelos ativos do mesmo tipo não podem cobrir o mesmo dia e horário na mesma vigência. */
  private async checkTemplate(t: Omit<TemplateInput, 'facilityId'>, facilityId: string, selfId: string | null) {
    if (!(await this.db.query(`SELECT 1 FROM operation_types WHERE id = $1`, [t.operationTypeId])).rowCount)
      throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { operationTypeId: 'catalog.invalidRef' });
    if (!t.active) return;
    const r = await this.db.query(
      `SELECT t.weekdays, t.start_time, t.end_time FROM slot_templates t
        WHERE t.facility_id = $1 AND t.operation_type_id = $2 AND t.active AND t.id IS DISTINCT FROM $3
          AND t.weekdays && $4::smallint[] AND t.start_time < $6::time AND t.end_time > $5::time
          AND daterange(t.valid_from, t.valid_to, '[]') && daterange($7::date, $8::date, '[]')
        LIMIT 1`,
      [facilityId, t.operationTypeId, selfId, t.weekdays, t.startTime, t.endTime, t.validFrom, t.validTo],
    );
    if (r.rowCount) {
      const o = r.rows[0];
      throw new AppError('slots.errors.overlap', HttpStatus.CONFLICT, { startTime: 'slots.errors.overlap' }, {
        from: hhmm(o.start_time),
        to: hhmm(o.end_time),
      });
    }
  }

  async createTemplate(t: TemplateInput, userId: string | null) {
    await this.facility(t.facilityId);
    await this.checkTemplate(t, t.facilityId, null);
    await this.db.query(
      `INSERT INTO slot_templates (tenant_id, facility_id, operation_type_id, weekdays, start_time, end_time, slot_minutes, capacity,
                                   priority_reserved, valid_from, valid_to, active, notes, created_by)
       VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [t.facilityId, t.operationTypeId, t.weekdays, t.startTime, t.endTime, t.slotMinutes, t.capacity, t.priorityReserved, t.validFrom, t.validTo, t.active, t.notes, userId],
    );
  }

  async updateTemplate(id: string, t: Omit<TemplateInput, 'facilityId'>) {
    const cur = await this.template(id);
    await this.checkTemplate(t, cur.facilityId, id);
    await this.db.query(
      `UPDATE slot_templates SET operation_type_id = $2, weekdays = $3, start_time = $4, end_time = $5, slot_minutes = $6, capacity = $7,
              priority_reserved = $8, valid_from = $9, valid_to = $10, active = $11, notes = $12
        WHERE id = $1`,
      [id, t.operationTypeId, t.weekdays, t.startTime, t.endTime, t.slotMinutes, t.capacity, t.priorityReserved, t.validFrom, t.validTo, t.active, t.notes],
    );
    return cur.facilityId;
  }

  async deleteTemplate(id: string) {
    const cur = await this.template(id);
    await this.db.query(`DELETE FROM slot_templates WHERE id = $1`, [id]);
    return cur.facilityId;
  }
}
