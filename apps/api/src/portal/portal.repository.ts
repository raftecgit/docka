import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { PortalAppointment, PortalGateState, PortalNotice, PortalOverview } from '@docka/shared';
import { AppError } from '../common/errors';

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const n = (v: unknown) => Number(v ?? 0);

export const noCompany = () => new AppError('portal.errors.noCompany', HttpStatus.FORBIDDEN);

/** Situação para a transportadora: o agendamento e, se houver, a visita do caminhão no gate. */
function stateOf(status: string, visit: string | null): PortalGateState {
  if (status === 'cancelled') return 'cancelled';
  if (status === 'no_show') return 'no_show';
  if (status === 'rejected' || visit === 'rejected') return 'rejected';
  if (status === 'completed' || visit === 'completed') return 'done';
  if (visit === 'in_yard' || visit === 'troubled' || status === 'in_process') return 'in_terminal';
  if (visit === 'pre_gate' || status === 'arrived') return 'pre_gate';
  return 'scheduled';
}

/**
 * Portal da transportadora: tudo é filtrado pela empresa do usuário logado (users.company_id).
 * Quem não é usuário de transportadora não usa o portal.
 */
export class PortalRepository {
  constructor(private readonly db: PoolClient) {}

  /** A empresa do usuário logado; sem empresa, o portal não abre. */
  async company() {
    const r = (
      await this.db.query(
        `SELECT c.id, c.legal_name, COALESCE(c.trade_name, c.legal_name) AS name, c.cnpj, c.status, c.rntrc
           FROM users u JOIN companies c ON c.id = u.company_id
          WHERE u.id = NULLIF(current_setting('app.user_id', true), '')::uuid`,
      )
    ).rows[0];
    if (!r) throw noCompany();
    return r as { id: string; legal_name: string; name: string; cnpj: string | null; status: string; rntrc: string | null };
  }

  async overview(facilityId: string, date: string): Promise<PortalOverview> {
    const c = await this.company();
    const f = (await this.db.query(`SELECT id, timezone FROM facilities WHERE id = $1`, [facilityId])).rows[0];
    if (!f) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { facilityId: 'catalog.invalidRef' });
    const tz: string = f.timezone;

    const rows = (
      await this.db.query(
        `SELECT a.id, a.reference, a.status, s.starts_at, upper(s.period) AS ends_at, COALESCE(o.name_i18n->>'pt-BR', o.name) AS op_name,
                d.full_name AS driver, ve.plate, tr.plate AS trailer_plate,
                (SELECT string_agg(COALESCE(i.container_number, i.cargo_description, i.booking_number), ', ' ORDER BY i.container_number NULLS LAST)
                   FROM appointment_items i WHERE i.appointment_id = a.id) AS units,
                v.status AS visit_status, v.pre_gate_at, v.gate_in_at, v.gate_out_at, v.turn_time_min, v.reject_reason
           FROM appointments a
           JOIN time_slots s ON s.id = a.slot_id
           JOIN operation_types o ON o.id = s.operation_type_id
           LEFT JOIN drivers d ON d.id = a.driver_id
           LEFT JOIN vehicles ve ON ve.id = a.vehicle_id
           LEFT JOIN trailers tr ON tr.id = a.trailer_id
           LEFT JOIN LATERAL (SELECT * FROM truck_visits x WHERE x.appointment_id = a.id ORDER BY x.created_at DESC LIMIT 1) v ON true
          WHERE a.company_id = $1 AND a.facility_id = $2 AND (s.starts_at AT TIME ZONE $4)::date = $3::date
          ORDER BY s.starts_at, a.reference`,
        [c.id, facilityId, date, tz],
      )
    ).rows;
    const appointments: PortalAppointment[] = rows.map((r) => ({
      id: r.id,
      reference: r.reference,
      startsAt: iso(r.starts_at)!,
      endsAt: iso(r.ends_at)!,
      operation: r.op_name,
      status: r.status,
      state: stateOf(r.status, r.visit_status),
      driver: r.driver,
      plate: r.plate,
      trailerPlate: r.trailer_plate,
      units: r.units,
      preGateAt: iso(r.pre_gate_at),
      gateInAt: iso(r.gate_in_at),
      gateOutAt: iso(r.gate_out_at),
      turnTimeMin: r.turn_time_min === null ? null : n(r.turn_time_min),
      rejectReason: r.reject_reason,
    }));

    const [days, live, noShow, turn, notices, drivers, vehicles] = await Promise.all([
      this.db.query(
        `SELECT g::date AS day, count(a.id)::int AS count
           FROM generate_series($3::date + 1, $3::date + 7, interval '1 day') g
           LEFT JOIN (appointments a JOIN time_slots s ON s.id = a.slot_id)
                  ON a.company_id = $1 AND a.facility_id = $2 AND a.status NOT IN ('cancelled', 'rejected')
                 AND (s.starts_at AT TIME ZONE $4)::date = g::date
          GROUP BY g ORDER BY g`,
        [c.id, facilityId, date, tz],
      ),
      this.db.query(`SELECT count(*)::int AS n FROM truck_visits WHERE company_id = $1 AND facility_id = $2 AND status IN ('pre_gate', 'in_yard', 'troubled')`, [c.id, facilityId]),
      this.db.query(
        `SELECT count(*)::int AS n FROM appointments a JOIN time_slots s ON s.id = a.slot_id
          WHERE a.company_id = $1 AND a.facility_id = $2 AND a.status = 'no_show' AND s.starts_at >= now() - interval '30 days'`,
        [c.id, facilityId],
      ),
      this.db.query(
        `SELECT round(avg(turn_time_min))::int AS avg FROM truck_visits
          WHERE company_id = $1 AND facility_id = $2 AND turn_time_min IS NOT NULL AND (gate_out_at AT TIME ZONE $4)::date = $3::date`,
        [c.id, facilityId, date, tz],
      ),
      this.notices(c.id, facilityId),
      this.db.query(
        `SELECT count(*) FILTER (WHERE d.identity_status = 'pending')::int AS pending,
                count(*) FILTER (WHERE d.identity_status = 'rejected')::int AS rejected,
                count(*) FILTER (WHERE d.cnh_expires_on < current_date + 30 OR d.mopp_expires_on < current_date + 30)::int AS expiring
           FROM drivers d
          WHERE EXISTS (SELECT 1 FROM driver_companies dc WHERE dc.driver_id = d.id AND dc.company_id = $1 AND (dc.valid_to IS NULL OR dc.valid_to >= current_date))`,
        [c.id],
      ),
      this.db.query(
        `WITH certs AS (
           SELECT v.id, (SELECT min(x.valid_until) FROM vehicle_certificates x WHERE x.vehicle_id = v.id) AS next FROM vehicles v WHERE v.company_id = $1
           UNION ALL
           SELECT t.id, (SELECT min(x.valid_until) FROM vehicle_certificates x WHERE x.trailer_id = t.id) FROM trailers t WHERE t.company_id = $1)
         SELECT count(*) FILTER (WHERE next < current_date)::int AS expired,
                count(*) FILTER (WHERE next >= current_date AND next < current_date + 30)::int AS expiring
           FROM certs`,
        [c.id],
      ),
    ]);
    const dr = drivers.rows[0];
    const vh = vehicles.rows[0];
    const attention = {
      driversPending: dr.pending,
      driversRejected: dr.rejected,
      driversExpiring: dr.expiring,
      vehiclesExpiring: vh.expiring,
      vehiclesExpired: vh.expired,
    };
    const active = appointments.filter((a) => !['cancelled', 'rejected'].includes(a.state));
    return {
      company: { id: c.id, name: c.name, legalName: c.legal_name, cnpj: c.cnpj, status: c.status, rntrc: c.rntrc },
      facilityId,
      timezone: tz,
      date,
      kpis: {
        today: active.length,
        inTerminal: live.rows[0].n,
        done: appointments.filter((a) => a.state === 'done').length,
        next7: days.rows.reduce((s, d) => s + d.count, 0),
        noShow30: noShow.rows[0].n,
        avgTurnMin: turn.rows[0].avg,
        pending: attention.driversPending + attention.driversRejected + attention.driversExpiring + attention.vehiclesExpiring + attention.vehiclesExpired,
      },
      days: days.rows.map((d) => ({ date: new Date(d.day).toISOString().slice(0, 10), count: d.count })),
      appointments,
      notices,
      attention,
    };
  }

  /** Restrições do terminal nos próximos 3 dias que afetam a transportadora, e as janelas fechadas. */
  private async notices(companyId: string, facilityId: string): Promise<PortalNotice[]> {
    const [cons, closed] = await Promise.all([
      this.db.query(
        `SELECT k.id, k.constraint_type, lower(k.period) AS f, upper(k.period) AS t, k.value, k.reason, COALESCE(o.name_i18n->>'pt-BR', o.name) AS op
           FROM capacity_constraints k LEFT JOIN operation_types o ON o.id = k.operation_type_id
          WHERE k.facility_id = $2 AND k.cancelled_at IS NULL AND k.period && tstzrange(now(), now() + interval '3 days')
            AND (k.company_id IS NULL OR k.company_id = $1)
          ORDER BY lower(k.period) LIMIT 20`,
        [companyId, facilityId],
      ),
      this.db.query(
        `SELECT s.id, s.starts_at, upper(s.period) AS t, s.closed_reason, COALESCE(o.name_i18n->>'pt-BR', o.name) AS op
           FROM time_slots s JOIN operation_types o ON o.id = s.operation_type_id
          WHERE s.facility_id = $1 AND s.status = 'closed' AND s.starts_at >= now() AND s.starts_at < now() + interval '3 days'
          ORDER BY s.starts_at LIMIT 20`,
        [facilityId],
      ),
    ]);
    return [
      ...cons.rows.map((k) => ({ id: k.id, kind: k.constraint_type, from: iso(k.f)!, to: iso(k.t)!, operation: k.op, value: k.value === null ? null : n(k.value), reason: k.reason })),
      ...closed.rows.map((s) => ({ id: s.id, kind: 'slot_closed' as const, from: iso(s.starts_at)!, to: iso(s.t)!, operation: s.op, value: null, reason: s.closed_reason })),
    ].sort((a, b) => a.from.localeCompare(b.from));
  }

  /** Aviso no sistema para a equipe do terminal que aprova motoristas. */
  async notifyDriverPending(driverId: string, company: string) {
    await this.db.query(
      `INSERT INTO notifications (tenant_id, user_id, channel, template_code, payload, locale)
       SELECT DISTINCT u.tenant_id, u.id, 'in_app', 'driver_pending',
              jsonb_build_object('motorista', d.full_name, 'empresa', $2::text, 'driverId', d.id), u.locale
         FROM drivers d
         JOIN users u ON u.tenant_id = d.tenant_id AND u.status = 'active' AND u.deleted_at IS NULL AND u.user_type = 'staff'
        WHERE d.id = $1
          AND EXISTS (SELECT 1 FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id AND rp.permission_code = 'drivers.approve'
                       WHERE ur.user_id = u.id AND (ur.valid_until IS NULL OR ur.valid_until > now()))`,
      [driverId, company],
    );
  }

  /** O motorista está ligado (hoje) à transportadora? */
  async ownsDriver(companyId: string, driverId: string) {
    return !!(
      await this.db.query(
        `SELECT 1 FROM driver_companies WHERE driver_id = $1 AND company_id = $2 AND (valid_to IS NULL OR valid_to >= current_date)`,
        [driverId, companyId],
      )
    ).rowCount;
  }

  /** Motorista já cadastrado no terminal (mesmo CPF ou documento): devolve o id. */
  async existingDriver(cpf: string | null, docType: string | null, docNumber: string | null, country: string) {
    const r = (
      await this.db.query(
        `SELECT id FROM drivers WHERE ($1::text IS NOT NULL AND cpf = $1)
             OR ($2::text IS NOT NULL AND id_document_country = $4 AND id_document_type = $2 AND id_document_number = $3) LIMIT 1`,
        [cpf, docType, docNumber, country],
      )
    ).rows[0];
    return (r?.id as string | undefined) ?? null;
  }

  /** Liga o motorista à transportadora, sem mexer nos outros vínculos dele. */
  async linkDriver(companyId: string, driverId: string) {
    await this.db.query(
      `INSERT INTO driver_companies (driver_id, company_id)
       SELECT $1, $2 WHERE NOT EXISTS (SELECT 1 FROM driver_companies WHERE driver_id = $1 AND company_id = $2 AND (valid_to IS NULL OR valid_to >= current_date))
       ON CONFLICT DO NOTHING`,
      [driverId, companyId],
    );
  }
}
