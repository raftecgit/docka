import { replaceBookingLines } from './booking-lines';
import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  CONTAINER_GROUPS,
  containerGroup,
  teuOf,
  type BookingContainer,
  type BookingDetail,
  type BookingInput,
  type ContainerGroup,
  type ExportBooking,
  type ExportPortRow,
  type ExportVesselCard,
  type ExportVesselDetail,
} from '@docka/shared';
import { AppError } from '../common/errors';

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
export const bookingNotFound = () => new AppError('bookings.errors.notFound', HttpStatus.NOT_FOUND);
export const visitNotFound = () => new AppError('bookings.errors.visitNotFound', HttpStatus.NOT_FOUND);

/** Agendamentos que ainda vão trazer o contêiner (chegou ao pré-gate conta: ainda não entrou). */
const SCHEDULED = `('requested', 'pending_release', 'confirmed', 'en_route', 'arrived')`;

type ItemRow = { booking_number: string; shipping_line_id: string | null; iso_type: string | null; container_number: string | null; status: string; reference: string; gin: Date | null; starts_at: Date };

/**
 * Recebimento de exportação por navio: o que está em booking × o que já entrou pelo gate × o que está agendado.
 * Recebido = item de agendamento do booking com passagem de entrada no gate. Agendado = agendamento ativo sem entrada.
 */
export class BookingsRepository {
  constructor(private readonly db: PoolClient) {}

  /* ---------------------------------------------------------------- */
  /* Navios                                                            */
  /* ---------------------------------------------------------------- */

  async vessels(facilityId: string): Promise<ExportVesselCard[]> {
    const r = await this.db.query(
      `SELECT v.id FROM vessel_visits v
        WHERE v.facility_id = $1 AND v.phase IN ('created', 'inbound', 'arrived', 'working', 'complete')
          AND (v.begin_receive_at IS NOT NULL OR EXISTS (SELECT 1 FROM bookings b WHERE b.vessel_visit_id = v.id))
        ORDER BY COALESCE(v.dry_cutoff_at, v.eta) NULLS LAST`,
      [facilityId],
    );
    const out: ExportVesselCard[] = [];
    for (const x of r.rows) {
      const d = await this.vessel(x.id, false);
      if (d) out.push(d);
    }
    return out;
  }

  /** Um navio. Com `full`, inclui matriz por porto × tipo, bookings, EDI e armadores. */
  async vessel(visitId: string, full = true): Promise<ExportVesselDetail | null> {
    const v = (
      await this.db.query(
        `SELECT v.*, s.name AS vessel_name, COALESCE(l.trade_name, l.legal_name) AS line_name, sv.code AS service_code,
                (SELECT fa.code FROM vessel_berthings b JOIN facility_areas fa ON fa.id = b.quay_area_id
                  WHERE b.vessel_visit_id = v.id ORDER BY b.sequence LIMIT 1) AS quay,
                vessel_gate_check(v.id, NULL, 'export_dry') AS gate_now, f.timezone
           FROM vessel_visits v JOIN vessels s ON s.id = v.vessel_id JOIN facilities f ON f.id = v.facility_id
           LEFT JOIN companies l ON l.id = v.shipping_line_id
           LEFT JOIN shipping_services sv ON sv.id = v.service_id
          WHERE v.id = $1`,
        [visitId],
      )
    ).rows[0];
    if (!v) return null;
    const bookings = await this.bookingsOf({ visitId });
    const receiving: ExportVesselCard['receiving'] =
      !v.gate_now ? 'open' : v.gate_now === 'beforeBeginReceive' || (v.begin_receive_at && new Date(v.begin_receive_at) > new Date()) ? 'notOpen' : 'closed';
    const live = bookings.filter((b) => b.status !== 'cancelled');
    const card: ExportVesselCard = {
      visitId: v.id,
      visitRef: v.visit_ref,
      vesselName: v.vessel_name,
      voyage: v.voyage_out,
      lineName: v.line_name,
      phase: v.phase,
      eta: iso(v.eta),
      beginReceiveAt: iso(v.begin_receive_at),
      dryCutoffAt: iso(v.dry_cutoff_at),
      timezone: v.timezone,
      receiving,
      booked: live.reduce((a, b) => a + b.booked, 0),
      received: live.reduce((a, b) => a + b.received - b.over, 0),
    };
    if (!full) return card as ExportVesselDetail;

    // matriz porto × grupo e indicadores (sem os cancelados)
    const groups = new Set<ContainerGroup>();
    const ports = new Map<string, ExportPortRow>();
    let bookedTeu = 0;
    let receivedTeu = 0;
    for (const b of live) {
      for (const l of b.lines) {
        groups.add(l.group);
        const pod = l.podUnlocode ?? '—';
        const row = ports.get(pod) ?? { pod, cells: {}, booked: 0, received: 0, missing: 0, scheduled: 0 };
        const cell = row.cells[l.group] ?? { booked: 0, received: 0 };
        cell.booked += l.quantity;
        row.booked += l.quantity;
        row.cells[l.group] = cell;
        ports.set(pod, row);
        bookedTeu += l.quantity * teuOf(l.isoType);
      }
      // recebidos e agendados entram no porto/grupo das linhas do próprio booking
      for (const [g, n] of Object.entries(b.receivedByGroup)) {
        const line = b.lines.find((l) => l.group === g) ?? b.lines[0];
        const pod = line?.podUnlocode ?? '—';
        const row = ports.get(pod) ?? { pod, cells: {}, booked: 0, received: 0, missing: 0, scheduled: 0 };
        const grp = g as ContainerGroup;
        groups.add(grp);
        const cell = row.cells[grp] ?? { booked: 0, received: 0 };
        cell.received += n;
        row.received += n;
        row.cells[grp] = cell;
        ports.set(pod, row);
        receivedTeu += n * (g.startsWith('20') ? 1 : 2);
      }
      const pod0 = b.lines[0]?.podUnlocode ?? '—';
      const row0 = ports.get(pod0);
      if (row0) row0.scheduled += b.scheduled;
    }
    for (const row of ports.values()) row.missing = Math.max(0, row.booked - row.received);
    const booked = live.reduce((a, b) => a + b.booked, 0);
    const receivedIn = live.reduce((a, b) => a + Math.min(b.received, b.booked), 0);
    const over = live.reduce((a, b) => a + b.over, 0);
    const scheduled = live.reduce((a, b) => a + Math.min(b.scheduled, b.missing), 0);
    const missing = live.reduce((a, b) => a + b.missing, 0);
    const missingTeu = bookedTeu - receivedTeu;

    const [edi, lines, portNames] = await Promise.all([
      this.db.query(
        `SELECT m.processed_at, f.received_at, m.action, m.business_key, m.summary, m.result
           FROM edi_messages m JOIN edi_files f ON f.id = m.edi_file_id
          WHERE m.vessel_visit_id = $1 OR m.booking_id IN (SELECT id FROM bookings WHERE vessel_visit_id = $1)
          ORDER BY COALESCE(m.processed_at, f.received_at) DESC LIMIT 8`,
        [visitId],
      ),
      this.db.query(
        `SELECT c.id, COALESCE(c.trade_name, c.legal_name) AS label FROM companies c
          WHERE c.id = $2 OR c.id IN (SELECT line_company_id FROM vessel_visit_lines WHERE vessel_visit_id = $1)
          ORDER BY 2`,
        [visitId, v.shipping_line_id],
      ),
      this.db.query(`SELECT unlocode AS code, name_i18n || jsonb_build_object('_', name) AS names FROM ports ORDER BY name`),
    ]);
    return {
      ...card,
      serviceCode: v.service_code,
      quay: v.quay,
      etb: iso(v.etb),
      vgmCutoffAt: iso(v.vgm_cutoff_at),
      docCutoffAt: iso(v.doc_cutoff_at),
      kpis: {
        booked, bookedTeu, bookings: live.length,
        received: receivedIn, receivedTeu,
        missing, missingTeu: Math.max(0, missingTeu),
        scheduled, unscheduled: Math.max(0, missing - scheduled), over,
      },
      groups: CONTAINER_GROUPS.filter((g) => groups.has(g)),
      ports: [...ports.values()].sort((a, z) => z.booked - a.booked),
      bookings: bookings.map(({ receivedByGroup: _r, ...b }) => b),
      edi: edi.rows.map((x) => ({ at: iso(x.processed_at ?? x.received_at)!, action: x.action, bookingNumber: x.business_key, summary: x.summary, result: x.result })),
      lines: lines.rows,
      portNames: portNames.rows,
    };
  }

  /* ---------------------------------------------------------------- */
  /* Bookings                                                          */
  /* ---------------------------------------------------------------- */

  /** Bookings com linhas, recebidos (por grupo), agendados e situação. */
  private async bookingsOf(where: { visitId?: string; id?: string }): Promise<(ExportBooking & { receivedByGroup: Record<string, number> })[]> {
    const r = await this.db.query(
      `SELECT b.*, COALESCE(l.trade_name, l.legal_name) AS line_name, COALESCE(sh.trade_name, sh.legal_name, b.shipper_name) AS shipper
         FROM bookings b JOIN companies l ON l.id = b.shipping_line_id LEFT JOIN companies sh ON sh.id = b.shipper_company_id
        WHERE ${where.id ? 'b.id = $1' : 'b.vessel_visit_id = $1'}
        ORDER BY b.booking_number`,
      [where.id ?? where.visitId],
    );
    if (!r.rowCount) return [];
    const ids = r.rows.map((x) => x.id);
    const [lines, items] = await Promise.all([
      this.db.query(`SELECT * FROM booking_lines WHERE booking_id = ANY($1) ORDER BY booking_id, id`, [ids]),
      this.db.query(
        `SELECT i.booking_number, i.shipping_line_id, COALESCE(i.iso_type, y.iso_type) AS iso_type, i.container_number, a.status, a.reference, s.starts_at,
                (SELECT min(g.processed_at) FROM gate_transactions g WHERE g.appointment_item_id = i.id AND g.stage = 'gate_in') AS gin
           FROM appointment_items i
           JOIN appointments a ON a.id = i.appointment_id
           JOIN time_slots s ON s.id = a.slot_id
           LEFT JOIN LATERAL (SELECT iso_type FROM yard_inventory y WHERE y.container_number = i.container_number ORDER BY arrived_at DESC LIMIT 1) y ON true
          WHERE i.booking_number = ANY($1)`,
        [r.rows.map((x) => x.booking_number)],
      ),
    ]);
    return r.rows.map((b) => {
      const ls = lines.rows.filter((l) => l.booking_id === b.id);
      // item do booking: mesmo número e, se o item tiver armador, o mesmo armador
      const mine = (items.rows as ItemRow[]).filter((i) => i.booking_number === b.booking_number && (!i.shipping_line_id || i.shipping_line_id === b.shipping_line_id));
      const recv = mine.filter((i) => i.gin);
      const sched = mine.filter((i) => !i.gin && SCHEDULED.includes(`'${i.status}'`));
      const receivedByGroup: Record<string, number> = {};
      for (const i of recv) {
        const g = containerGroup(i.iso_type);
        receivedByGroup[g] = (receivedByGroup[g] ?? 0) + 1;
      }
      const booked = ls.reduce((a, l) => a + l.quantity, 0);
      const received = recv.length;
      const missing = b.status === 'cancelled' ? 0 : Math.max(0, booked - received);
      const over = Math.max(0, received - booked);
      const state: ExportBooking['state'] =
        b.status === 'cancelled' ? 'cancelled' : b.status === 'closed' ? 'closed' : over > 0 ? 'over' : received >= booked && booked > 0 ? 'complete' : received === 0 ? 'none' : 'partial';
      return {
        id: b.id,
        bookingNumber: b.booking_number,
        vesselVisitId: b.vessel_visit_id,
        lineId: b.shipping_line_id,
        lineName: b.line_name,
        shipperCompanyId: b.shipper_company_id,
        shipperName: b.shipper,
        status: b.status,
        source: b.source,
        overrideCutoff: b.override_cutoff,
        pods: [...new Set(ls.map((l) => l.pod_unlocode).filter(Boolean))] as string[],
        lines: ls.map((l) => ({
          id: l.id, podUnlocode: l.pod_unlocode, isoType: l.iso_type, group: containerGroup(l.iso_type), quantity: l.quantity,
          isReefer: l.is_reefer, isDangerous: l.is_dangerous, imoClass: l.imo_class, commodity: l.commodity,
        })),
        booked,
        received,
        missing,
        over,
        scheduled: b.status === 'cancelled' ? 0 : sched.length,
        state,
        lastEdiAt: iso(b.last_edi_at),
        updatedAt: iso(b.updated_at)!,
        receivedByGroup,
      };
    });
  }

  async booking(id: string): Promise<BookingDetail> {
    const [b] = await this.bookingsOf({ id });
    if (!b) throw bookingNotFound();
    const v = (await this.db.query(`SELECT v.visit_ref, s.name FROM vessel_visits v JOIN vessels s ON s.id = v.vessel_id WHERE v.id = $1`, [b.vesselVisitId])).rows[0];
    const c = await this.db.query(
      `SELECT i.container_number, COALESCE(i.iso_type, y.iso_type) AS iso_type, a.status, a.reference, s.starts_at,
              (SELECT min(g.processed_at) FROM gate_transactions g WHERE g.appointment_item_id = i.id AND g.stage = 'gate_in') AS gin
         FROM appointment_items i JOIN appointments a ON a.id = i.appointment_id JOIN time_slots s ON s.id = a.slot_id
         LEFT JOIN LATERAL (SELECT iso_type FROM yard_inventory y WHERE y.container_number = i.container_number ORDER BY arrived_at DESC LIMIT 1) y ON true
        WHERE i.booking_number = $1 AND (i.shipping_line_id IS NULL OR i.shipping_line_id = $2)
          AND (a.status IN ${SCHEDULED} OR EXISTS (SELECT 1 FROM gate_transactions g WHERE g.appointment_item_id = i.id AND g.stage = 'gate_in'))
        ORDER BY gin NULLS LAST, s.starts_at`,
      [b.bookingNumber, b.lineId],
    );
    const { receivedByGroup: _r, ...rest } = b;
    return {
      ...rest,
      visitRef: v?.visit_ref ?? null,
      vesselName: v?.name ?? null,
      containers: c.rows.map(
        (x): BookingContainer => ({
          container: x.container_number ?? '—',
          isoType: x.iso_type,
          status: x.gin ? 'received' : 'scheduled',
          at: iso(x.gin ?? x.starts_at),
          reference: x.reference,
          appointmentStatus: x.status,
        }),
      ),
    };
  }

  private async checkRefs(b: BookingInput) {
    const fields: Record<string, string> = {};
    if (!(await this.db.query(`SELECT 1 FROM vessel_visits WHERE id = $1`, [b.vesselVisitId])).rowCount) fields.vesselVisitId = 'catalog.invalidRef';
    if (!(await this.db.query(`SELECT 1 FROM companies WHERE id = $1 AND company_type = 'shipping_line'`, [b.shippingLineId])).rowCount) fields.shippingLineId = 'catalog.invalidRef';
    if (b.shipperCompanyId && !(await this.db.query(`SELECT 1 FROM companies WHERE id = $1 AND company_type IN ('cargo_owner', 'freight_forwarder', 'customs_broker')`, [b.shipperCompanyId])).rowCount) {
      fields.shipperCompanyId = 'catalog.invalidRef';
    }
    if (Object.keys(fields).length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, fields);
  }

  private async saveLines(id: string, b: BookingInput) {
    await replaceBookingLines(this.db, id, async () => {
      for (const l of b.lines) {
        await this.db.query(
          `INSERT INTO booking_lines (tenant_id, booking_id, pod_unlocode, iso_type, cargo_kind, quantity, is_reefer, is_dangerous, imo_class, commodity)
           VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2, $3, 'container', $4, $5, $6, $7, $8)`,
          [id, l.podUnlocode, l.isoType, l.quantity, containerGroup(l.isoType).endsWith('RF'), l.isDangerous, l.isDangerous ? l.imoClass : null, l.commodity],
        );
      }
    });
  }

  private duplicate(e: unknown): never {
    if ((e as { code?: string }).code === '23505') {
      throw new AppError('bookings.errors.duplicate', HttpStatus.CONFLICT, { bookingNumber: 'bookings.errors.duplicate' });
    }
    throw e;
  }

  async create(b: BookingInput): Promise<string> {
    await this.checkRefs(b);
    try {
      await this.db.query('SAVEPOINT bk');
      const r = await this.db.query(
        `INSERT INTO bookings (tenant_id, vessel_visit_id, shipping_line_id, booking_number, shipper_company_id, shipper_name, status, source, override_cutoff)
         VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2, $3, $4, $5, 'active', 'manual', $6) RETURNING id`,
        [b.vesselVisitId, b.shippingLineId, b.bookingNumber, b.shipperCompanyId, b.shipperName, b.overrideCutoff],
      );
      await this.saveLines(r.rows[0].id, b);
      return r.rows[0].id;
    } catch (e) {
      await this.db.query('ROLLBACK TO SAVEPOINT bk');
      this.duplicate(e);
    }
  }

  async update(id: string, b: BookingInput) {
    await this.booking(id);
    await this.checkRefs(b);
    try {
      await this.db.query('SAVEPOINT bk');
      await this.db.query(
        `UPDATE bookings SET vessel_visit_id = $2, shipping_line_id = $3, booking_number = $4, shipper_company_id = $5, shipper_name = $6, override_cutoff = $7
          WHERE id = $1`,
        [id, b.vesselVisitId, b.shippingLineId, b.bookingNumber, b.shipperCompanyId, b.shipperName, b.overrideCutoff],
      );
      await this.saveLines(id, b);
    } catch (e) {
      await this.db.query('ROLLBACK TO SAVEPOINT bk');
      this.duplicate(e);
    }
  }

  async setStatus(id: string, status: string) {
    await this.booking(id);
    await this.db.query(`UPDATE bookings SET status = $2 WHERE id = $1`, [id, status]);
  }
}
