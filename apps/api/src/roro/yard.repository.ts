import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  parseRead,
  YARD_FLAGS,
  type FoundVehicle,
  type KeyBox,
  type KeyBoxView,
  type KeyPartyKind,
  type KeyReceiptRow,
  type KeyVehicleRow,
  type TroubleKind,
  type TroubleRow,
  type YardFlag,
  type YardSearchQuery,
  type YardSearchResult,
} from '@docka/shared';
import { AppError } from '../common/errors';
import { ON_LANE, PATH, RoroRepository, troubleOf, vehicleNotFound } from './roro.repository';

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const TENANT = `NULLIF(current_setting('app.tenant_id', true), '')::uuid`;
const USER = `NULLIF(current_setting('app.user_id', true), '')::uuid`;
const conflict = (code: string, values?: Record<string, unknown>) => new AppError(code, HttpStatus.CONFLICT, undefined, values);
const invalid = (field: string, code: string, values?: Record<string, unknown>) =>
  new AppError(values ? code : 'errors.validation', HttpStatus.BAD_REQUEST, { [field]: code }, values);
const notFound = () => new AppError('errors.notFound', HttpStatus.NOT_FOUND);
/** Veículo ainda sob responsabilidade do terminal. */
const LIVE = `('delivered','loaded_on_vessel','cancelled')`;
const PAGE = 50;

const OPEN_TROUBLES = `ARRAY(SELECT t.kind FROM vehicle_troubles t WHERE t.vehicle_id = v.id AND t.resolved_at IS NULL ORDER BY t.kind)`;
const ACTIVE_HOLDS = `ARRAY(SELECT h.hold_type FROM vehicle_holds h WHERE h.vehicle_id = v.id AND h.released_at IS NULL ORDER BY h.hold_type)`;
const KEY_PLACE = `CASE WHEN v.no_key THEN NULL WHEN kb.id IS NOT NULL THEN kb.code || ' · ' || v.key_slot WHEN v.key_holder IS NOT NULL THEN v.key_holder ELSE v.key_location END`;

export class YardRepository {
  readonly roro: RoroRepository;
  constructor(
    private readonly db: PoolClient,
    permissions: string[],
  ) {
    this.roro = new RoroRepository(db, permissions);
  }

  private async lockVehicle(id: string) {
    const v = (await this.db.query(`SELECT * FROM cargo_vehicles WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!v) throw vehicleNotFound();
    return v;
  }

  // ------------------------------------------------------------------ busca no pátio
  /** Estoque do pátio com a situação de cada veículo; contagem por situação sobre o mesmo recorte. */
  async search(q: YardSearchQuery): Promise<YardSearchResult> {
    await this.roro.facility(q.facilityId);
    const vals: unknown[] = [q.facilityId];
    const add = (v: unknown) => (vals.push(v), `$${vals.length}`);
    const w = [`v.facility_id = $1`, `v.status IN ${ON_LANE}`];
    if (q.q) {
      const t = q.q.toUpperCase().replace(/[\s.\-_]/g, '');
      const p = add(t);
      w.push(`(v.vin = ${p} OR right(v.vin, length(${p})) = ${p} OR ${p} = ANY (v.scan_codes) OR upper(replace(v.plate, '-', '')) = ${p})`);
    }
    if (q.pod) w.push(`v.pod_unlocode = ${add(q.pod.toUpperCase())}`);
    if (q.unitId)
      w.push(`v.storage_unit_id IN (WITH RECURSIVE sub AS (SELECT id FROM storage_units WHERE id = ${add(q.unitId)}::uuid
               UNION ALL SELECT s.id FROM storage_units s JOIN sub ON s.parent_id = sub.id) SELECT id FROM sub)`);
    const base = `SELECT ${this.roro.rowSelect}, v.yard_slot, v.yard_lat, v.yard_lng, v.plate, v.vessel_visit_id, ${KEY_PLACE} AS key_place,
        ${OPEN_TROUBLES} AS troubles,
        CASE WHEN v.yard_slot IS NOT NULL AND v.storage_unit_id IS NOT NULL THEN
          ARRAY(SELECT o.vin FROM cargo_vehicles o WHERE o.storage_unit_id = v.storage_unit_id AND o.yard_slot = v.yard_slot AND o.id <> v.id AND o.status IN ${ON_LANE} ORDER BY o.vin)
        ELSE '{}' END AS dups
      FROM cargo_vehicles v ${this.roro.rowJoins} LEFT JOIN roro_key_boxes kb ON kb.id = v.key_box_id WHERE ${w.join(' AND ')}`;
    const flagged = `SELECT y.*,
        (y.storage_unit_id IS NOT NULL) AS f_allocated, (y.storage_unit_id IS NULL) AS f_no_position,
        (cardinality(y.dups) > 0) AS f_duplicate, (cardinality(y.troubles) > 0) AS f_trouble,
        (y.flow IN ('export','transshipment') AND y.status = 'in_yard' AND y.storage_unit_id IS NOT NULL AND y.vessel_visit_id IS NOT NULL
          AND cardinality(y.holds) = 0 AND cardinality(y.troubles) = 0 AND cardinality(y.dups) = 0) AS f_ready
      FROM (${base}) y`;
    const c = (
      await this.db.query(
        `SELECT count(*)::int total, ${YARD_FLAGS.map((f) => `count(*) FILTER (WHERE f_${f})::int AS ${f}`).join(', ')} FROM (${flagged}) z`,
        vals,
      )
    ).rows[0];
    const where = q.flag ? `WHERE f_${q.flag}` : '';
    const total = q.flag ? c[q.flag] : c.total;
    const rows = await this.db.query(
      `SELECT * FROM (${flagged}) z ${where} ORDER BY f_duplicate DESC, f_no_position DESC, position NULLS FIRST, yard_slot NULLS LAST, vin
        LIMIT ${PAGE} OFFSET ${(q.page - 1) * PAGE}`,
      vals,
    );
    return {
      total,
      counts: Object.fromEntries(YARD_FLAGS.map((f) => [f, c[f]])) as Record<YardFlag, number>,
      rows: rows.rows.map((r) => ({
        ...this.roro.row(r),
        laneId: r.storage_unit_id,
        slot: r.yard_slot,
        gps: r.yard_lat != null ? { lat: Number(r.yard_lat), lng: Number(r.yard_lng) } : null,
        plate: r.plate,
        flags: YARD_FLAGS.filter((f) => r[`f_${f}`]),
        troubles: r.troubles,
        duplicateOf: r.dups,
        key: r.key_place,
      })),
    };
  }

  /** O que o operador leu → veículos ainda no terminal (VIN, cauda, PIN, placa ou identificador provisório). */
  async find(facilityId: string, read: string): Promise<FoundVehicle[]> {
    await this.roro.facility(facilityId);
    const r = parseRead(read);
    const rows = await this.db.query(
      `SELECT v.id, v.vin, v.brand, v.model, v.color, v.status, v.storage_unit_id, v.yard_slot, v.pod_unlocode,
              CASE WHEN su.id IS NOT NULL THEN ${PATH('su')} END AS position, ${KEY_PLACE} AS key_place, ${ACTIVE_HOLDS} AS holds, ${OPEN_TROUBLES} AS troubles
         FROM cargo_vehicles v LEFT JOIN storage_units su ON su.id = v.storage_unit_id LEFT JOIN roro_key_boxes kb ON kb.id = v.key_box_id
        WHERE v.facility_id = $1 AND v.status NOT IN ${LIVE}
          AND (v.vin = $2 OR $3 = ANY (v.scan_codes) OR ($4::text IS NOT NULL AND right(v.vin, length($4)) = $4) OR upper(replace(v.plate, '-', '')) = $3 OR v.vin = $5)
        ORDER BY v.vin LIMIT 10`,
      [facilityId, r.vin ?? r.code, r.code, r.tail, read.trim().toUpperCase()],
    );
    return rows.rows.map((x) => ({
      id: x.id, vin: x.vin, make: x.brand, model: x.model, color: x.color, status: x.status, position: x.position, laneId: x.storage_unit_id,
      slot: x.yard_slot, pod: x.pod_unlocode, holds: x.holds, troubles: x.troubles, key: x.key_place,
    }));
  }

  // ------------------------------------------------------------------ claviculários
  async boxes(facilityId: string): Promise<KeyBox[]> {
    await this.roro.facility(facilityId);
    const r = await this.db.query(
      `SELECT b.*, (SELECT count(*)::int FROM cargo_vehicles v WHERE v.key_box_id = b.id AND v.status NOT IN ${LIVE}) AS used
         FROM roro_key_boxes b WHERE b.facility_id = $1 ORDER BY b.active DESC, b.code`,
      [facilityId],
    );
    return r.rows.map((b) => ({ id: b.id, code: b.code, name: b.name, slots: b.slots, used: b.used, active: b.active }));
  }
  async addBox(i: { facilityId: string; code: string; name: string | null; slots: number }) {
    await this.roro.facility(i.facilityId);
    const r = await this.db.query(
      `INSERT INTO roro_key_boxes (tenant_id, facility_id, code, name, slots) VALUES (${TENANT}, $1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING id`,
      [i.facilityId, i.code, i.name, i.slots],
    );
    if (!r.rowCount) throw invalid('code', 'roro.errors.codeTaken');
    return r.rows[0].id as string;
  }
  async updateBox(id: string, u: { name?: string | null; slots?: number; active?: boolean }) {
    const b = (await this.db.query(`SELECT * FROM roro_key_boxes WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!b) throw notFound();
    const use = (await this.db.query(`SELECT count(*)::int n, COALESCE(max(key_slot), 0)::int top FROM cargo_vehicles WHERE key_box_id = $1 AND status NOT IN ${LIVE}`, [id])).rows[0];
    if (u.slots != null && u.slots < use.top) throw invalid('slots', 'roro.keys.errors.slotsInUse', { top: use.top });
    if (u.active === false && use.n) throw invalid('active', 'roro.keys.errors.boxNotEmpty', { n: use.n });
    await this.db.query(
      `UPDATE roro_key_boxes SET name = CASE WHEN $2 THEN $3 ELSE name END, slots = COALESCE($4, slots), active = COALESCE($5, active) WHERE id = $1`,
      [id, u.name !== undefined, u.name ?? null, u.slots ?? null, u.active ?? null],
    );
  }
  async box(id: string): Promise<KeyBoxView> {
    const b = (await this.db.query(`SELECT * FROM roro_key_boxes WHERE id = $1`, [id])).rows[0];
    if (!b) throw notFound();
    const vs = await this.db.query(
      `SELECT id, vin, brand, model, key_count, key_tag, key_slot FROM cargo_vehicles WHERE key_box_id = $1 AND status NOT IN ${LIVE} ORDER BY key_slot`,
      [id],
    );
    const at = new Map(vs.rows.map((v) => [v.key_slot, v]));
    return {
      id: b.id, code: b.code, name: b.name, slots: b.slots, used: vs.rowCount ?? 0, active: b.active,
      places: Array.from({ length: b.slots }, (_, k) => {
        const v = at.get(k + 1);
        return { slot: k + 1, vehicle: v ? { id: v.id, vin: v.vin, make: v.brand, model: v.model, keyCount: v.key_count, keyTag: v.key_tag } : null };
      }),
    };
  }

  /** Chaves dos veículos ainda no terminal, com onde cada uma está. */
  async keyVehicles(facilityId: string, q: string | null, place: string | null): Promise<KeyVehicleRow[]> {
    await this.roro.facility(facilityId);
    const vals: unknown[] = [facilityId];
    const w = [`v.facility_id = $1`, `v.status NOT IN ${LIVE}`, `v.status <> 'expected'`];
    if (q) {
      vals.push(q.toUpperCase().replace(/[\s.\-_]/g, ''));
      w.push(`(v.vin = $2 OR right(v.vin, length($2)) = $2 OR v.key_tag = $2 OR $2 = ANY (v.scan_codes))`);
    }
    const PLACE = `CASE WHEN v.no_key THEN 'none' WHEN v.key_box_id IS NOT NULL THEN 'box' WHEN v.key_holder IS NOT NULL THEN 'out' ELSE 'unknown' END`;
    if (place) {
      vals.push(place);
      w.push(`${PLACE} = $${vals.length}`);
    }
    const r = await this.db.query(
      `SELECT v.id, v.vin, v.brand, v.model, v.status, v.key_tag, v.key_count, v.no_key, kb.code AS box, v.key_slot, v.key_holder, v.key_holder_kind, v.key_out_at,
              CASE WHEN su.id IS NOT NULL THEN ${PATH('su')} END AS position, ${ACTIVE_HOLDS} AS holds, ${PLACE} AS place
         FROM cargo_vehicles v LEFT JOIN storage_units su ON su.id = v.storage_unit_id LEFT JOIN roro_key_boxes kb ON kb.id = v.key_box_id
        WHERE ${w.join(' AND ')}
        ORDER BY (${PLACE} = 'out') DESC, v.key_out_at NULLS LAST, v.vin LIMIT 300`,
      vals,
    );
    return r.rows.map((v) => ({
      id: v.id, vin: v.vin, make: v.brand, model: v.model, status: v.status, position: v.position, keyTag: v.key_tag, keyCount: v.key_count, noKey: v.no_key,
      box: v.box, slot: v.key_slot, holder: v.key_holder, holderKind: v.key_holder_kind, outAt: iso(v.key_out_at), holds: v.holds, place: v.place,
    }));
  }

  // ------------------------------------------------------------------ custódia da chave
  /** Guarda a chave no claviculário. Volta de quem estava com ela; fecha a ocorrência "sem chave". */
  async store(vehicleId: string, i: { boxId: string; slot: number | null; keyCount: number | null; keyTag: string | null; fromParty: string | null }) {
    const v = await this.lockVehicle(vehicleId);
    if (['delivered', 'loaded_on_vessel', 'cancelled'].includes(v.status)) throw conflict('roro.errors.closed');
    const b = (await this.db.query(`SELECT * FROM roro_key_boxes WHERE id = $1 AND facility_id = $2 FOR UPDATE`, [i.boxId, v.facility_id])).rows[0];
    if (!b) throw invalid('boxId', 'catalog.invalidRef');
    if (!b.active) throw invalid('boxId', 'roro.keys.errors.boxInactive', { box: b.code });
    let slot = i.slot;
    if (slot != null) {
      if (slot > b.slots) throw invalid('slot', 'roro.keys.errors.slotRange', { max: b.slots });
      const other = (
        await this.db.query(`SELECT vin FROM cargo_vehicles WHERE key_box_id = $1 AND key_slot = $2 AND id <> $3 AND status NOT IN ${LIVE}`, [b.id, slot, v.id])
      ).rows[0];
      if (other) throw invalid('slot', 'roro.keys.errors.slotTaken', { slot, vin: other.vin });
    } else if (v.key_box_id === b.id) slot = v.key_slot;
    else {
      slot = (
        await this.db.query(
          `SELECT s FROM generate_series(1, $2::int) s WHERE NOT EXISTS (SELECT 1 FROM cargo_vehicles c WHERE c.key_box_id = $1 AND c.key_slot = s AND c.status NOT IN ${LIVE}) ORDER BY s LIMIT 1`,
          [b.id, b.slots],
        )
      ).rows[0]?.s;
      if (!slot) throw invalid('boxId', 'roro.keys.errors.boxFull', { box: b.code });
    }
    const action = v.key_holder ? 'returned' : i.fromParty ? 'received' : v.key_box_id ? 'moved' : 'stored';
    await this.db.query(
      `UPDATE cargo_vehicles SET key_box_id = $2, key_slot = $3, key_location = $4, key_holder = NULL, key_holder_kind = NULL, key_out_at = NULL, no_key = false,
              key_count = COALESCE($5, key_count, 1), key_tag = COALESCE($6, key_tag) WHERE id = $1`,
      [v.id, b.id, slot, `${b.code} · ${slot}`, i.keyCount, i.keyTag],
    );
    await this.roro.event(v.id, v.facility_id, 'key', {
      action, box: b.code, slot, from: v.key_holder ?? i.fromParty ?? null, count: i.keyCount ?? v.key_count ?? 1, tag: i.keyTag ?? v.key_tag,
    });
    const t = (
      await this.db.query(
        `UPDATE vehicle_troubles SET resolved_at = now(), resolved_by = ${USER}, resolution = $2 WHERE vehicle_id = $1 AND kind = 'no_key' AND resolved_at IS NULL RETURNING id`,
        [v.id, `Chave guardada em ${b.code} · ${slot}`],
      )
    ).rowCount;
    if (t) await this.roro.event(v.id, v.facility_id, 'trouble', { kind: 'no_key', resolved: true, resolution: `${b.code} · ${slot}` });
    return { box: b.code as string, slot: slot as number };
  }

  /** Entrega de chaves em lote, com recibo para assinatura. Cegonha só leva chave de veículo sem bloqueio. */
  async handover(i: { facilityId: string; vehicleIds: string[]; partyKind: KeyPartyKind; partyName: string; partyDoc: string | null; plate: string | null; notes: string | null }) {
    await this.roro.facility(i.facilityId);
    const ids = [...new Set(i.vehicleIds)].sort();
    const vs = (await this.db.query(`SELECT * FROM cargo_vehicles WHERE id = ANY ($1) ORDER BY id FOR UPDATE`, [ids])).rows;
    if (vs.length !== ids.length || vs.some((v) => v.facility_id !== i.facilityId)) throw invalid('vehicleIds', 'catalog.invalidRef');
    for (const v of vs) {
      if (['delivered', 'loaded_on_vessel', 'cancelled'].includes(v.status)) throw invalid('vehicleIds', 'roro.keys.errors.vehicleClosed', { vin: v.vin });
      if (v.no_key) throw invalid('vehicleIds', 'roro.keys.errors.noKey', { vin: v.vin });
      if (v.key_holder) throw invalid('vehicleIds', 'roro.keys.errors.keyOut', { vin: v.vin, holder: v.key_holder });
      if (i.partyKind === 'carrier') {
        const h = (await this.db.query(`SELECT hold_type FROM vehicle_holds WHERE vehicle_id = $1 AND released_at IS NULL ORDER BY 1 LIMIT 1`, [v.id])).rows[0];
        if (h) throw invalid('vehicleIds', 'roro.keys.errors.held', { vin: v.vin });
      }
    }
    const year = new Date().getFullYear() % 100;
    const number = `CH${year}-${String((await this.db.query(`SELECT nextval('roro_key_receipt_seq') n`)).rows[0].n).padStart(6, '0')}`;
    const rid = (
      await this.db.query(
        `INSERT INTO roro_key_receipts (tenant_id, facility_id, number, party_kind, party_name, party_doc, plate, notes, created_by)
         VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, $7, ${USER}) RETURNING id`,
        [i.facilityId, number, i.partyKind, i.partyName, i.partyDoc, i.plate?.toUpperCase() ?? null, i.notes],
      )
    ).rows[0].id as string;
    const boxes = new Map((await this.db.query(`SELECT id, code FROM roro_key_boxes WHERE facility_id = $1`, [i.facilityId])).rows.map((b) => [b.id, b.code]));
    for (const v of vs) {
      const from = v.key_box_id ? `${boxes.get(v.key_box_id)} · ${v.key_slot}` : v.key_location;
      await this.db.query(
        `INSERT INTO roro_key_receipt_items (receipt_id, tenant_id, vehicle_id, key_count, key_tag, from_place) VALUES ($1, ${TENANT}, $2, $3, $4, $5)`,
        [rid, v.id, v.key_count ?? 1, v.key_tag, from],
      );
      await this.db.query(
        `UPDATE cargo_vehicles SET key_box_id = NULL, key_slot = NULL, key_holder = $2, key_holder_kind = $3, key_out_at = now(), key_location = $4 WHERE id = $1`,
        [v.id, i.partyName, i.partyKind, i.partyName],
      );
      await this.roro.event(v.id, v.facility_id, 'key', {
        action: 'handed_over', from, to: i.partyName, kind: i.partyKind, doc: i.partyDoc, plate: i.plate, receipt: number, count: v.key_count ?? 1,
      });
    }
    return rid;
  }

  /** Chave não encontrada: sai do claviculário e abre a ocorrência "sem chave". */
  async missing(vehicleId: string, notes: string | null) {
    const v = await this.lockVehicle(vehicleId);
    if (['delivered', 'loaded_on_vessel', 'cancelled'].includes(v.status)) throw conflict('roro.errors.closed');
    await this.db.query(`UPDATE cargo_vehicles SET key_box_id = NULL, key_slot = NULL, key_holder = NULL, key_holder_kind = NULL, key_out_at = NULL, key_location = NULL WHERE id = $1`, [v.id]);
    await this.roro.event(v.id, v.facility_id, 'key', { action: 'missing', notes });
    await this.addTrouble(v.id, 'no_key', notes, 'web', true);
  }

  async receipts(facilityId: string): Promise<KeyReceiptRow[]> {
    await this.roro.facility(facilityId);
    const r = await this.db.query(
      `SELECT r.*, u.name AS created_name, (SELECT count(*)::int FROM roro_key_receipt_items i WHERE i.receipt_id = r.id) AS n
         FROM roro_key_receipts r LEFT JOIN users u ON u.id = r.created_by WHERE r.facility_id = $1 ORDER BY r.created_at DESC LIMIT 200`,
      [facilityId],
    );
    return r.rows.map((x) => ({
      id: x.id, number: x.number, partyKind: x.party_kind, partyName: x.party_name, partyDoc: x.party_doc, plate: x.plate, notes: x.notes,
      createdAt: iso(x.created_at)!, createdBy: x.created_name, vehicles: x.n,
    }));
  }
  async receipt(id: string) {
    const r = (
      await this.db.query(
        `SELECT r.*, u.name AS created_name, f.code AS facility_code, f.name AS facility_name FROM roro_key_receipts r
           LEFT JOIN users u ON u.id = r.created_by JOIN facilities f ON f.id = r.facility_id WHERE r.id = $1`,
        [id],
      )
    ).rows[0];
    if (!r) throw notFound();
    const items = await this.db.query(
      `SELECT i.*, v.vin, v.brand, v.model, v.color FROM roro_key_receipt_items i JOIN cargo_vehicles v ON v.id = i.vehicle_id WHERE i.receipt_id = $1 ORDER BY v.vin`,
      [id],
    );
    return { r, items: items.rows };
  }

  // ------------------------------------------------------------------ ocorrências
  async addTrouble(vehicleId: string, kind: TroubleKind, notes: string | null, source: 'web' | 'mobile' = 'web', quiet = false) {
    const v = await this.lockVehicle(vehicleId);
    if (['delivered', 'loaded_on_vessel', 'cancelled'].includes(v.status)) throw conflict('roro.errors.closed');
    const r = await this.db.query(
      `INSERT INTO vehicle_troubles (tenant_id, facility_id, vehicle_id, kind, notes, source, reported_by) VALUES (${TENANT}, $1, $2, $3, $4, $5, ${USER})
       ON CONFLICT DO NOTHING RETURNING id`,
      [v.facility_id, v.id, kind, notes, source],
    );
    if (!r.rowCount) {
      if (quiet) return null;
      throw invalid('kind', 'roro.trouble.errors.exists');
    }
    await this.roro.event(v.id, v.facility_id, 'trouble', { kind, notes }, null, null, source);
    return r.rows[0].id as string;
  }
  async resolveTrouble(id: string, resolution: string) {
    const t = (await this.db.query(`SELECT * FROM vehicle_troubles WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!t) throw new AppError('roro.trouble.errors.notFound', HttpStatus.NOT_FOUND);
    if (t.resolved_at) throw conflict('roro.trouble.errors.resolved');
    await this.db.query(`UPDATE vehicle_troubles SET resolved_at = now(), resolved_by = ${USER}, resolution = $2 WHERE id = $1`, [id, resolution]);
    await this.roro.event(t.vehicle_id, t.facility_id, 'trouble', { kind: t.kind, resolved: true, resolution });
    return t.vehicle_id as string;
  }
  async troubles(q: { facilityId: string; status: 'open' | 'resolved' | 'all'; kind: string | null; visitId: string | null }): Promise<TroubleRow[]> {
    await this.roro.facility(q.facilityId);
    const vals: unknown[] = [q.facilityId];
    const w = [`t.facility_id = $1`];
    if (q.status === 'open') w.push(`t.resolved_at IS NULL`);
    if (q.status === 'resolved') w.push(`t.resolved_at IS NOT NULL`);
    if (q.kind) (vals.push(q.kind), w.push(`t.kind = $${vals.length}`));
    if (q.visitId) (vals.push(q.visitId), w.push(`v.vessel_visit_id = $${vals.length}::uuid`));
    const r = await this.db.query(
      `SELECT t.*, ur.name AS reported_name, us.name AS resolved_name, v.vin, v.brand, v.model, v.status,
              CASE WHEN su.id IS NOT NULL THEN ${PATH('su')} END AS position, vs.name || COALESCE(' · ' || COALESCE(vv.voyage_out, vv.voyage_in), '') AS vessel
         FROM vehicle_troubles t JOIN cargo_vehicles v ON v.id = t.vehicle_id
         LEFT JOIN storage_units su ON su.id = v.storage_unit_id LEFT JOIN vessel_visits vv ON vv.id = v.vessel_visit_id LEFT JOIN vessels vs ON vs.id = vv.vessel_id
         LEFT JOIN users ur ON ur.id = t.reported_by LEFT JOIN users us ON us.id = t.resolved_by
        WHERE ${w.join(' AND ')} ORDER BY t.resolved_at IS NULL DESC, t.reported_at DESC LIMIT 500`,
      vals,
    );
    return r.rows.map((x) => ({
      ...troubleOf(x), vehicleId: x.vehicle_id, vin: x.vin, make: x.brand, model: x.model, status: x.status, position: x.position, vessel: x.vessel,
    }));
  }
}
