import { HttpStatus } from '@nestjs/common';
import { QUERY_DEFS } from '@docka/shared';
import { AppError } from '../common/errors';
import { clientFilter, containerVisible, docVisible, type Params, type Scope } from './scope';

/**
 * SQL de cada consulta do portal externo. Cada função devolve um SELECT cujas colunas têm
 * exatamente as chaves de QUERY_DEFS (entre aspas). O motor (external.controller) põe por cima
 * a ordenação, a paginação e o total.
 */
export interface QueryInput {
  tab?: string;
  q: string;
  client?: string;
  from?: string;
  to?: string;
  visit?: string;
  [k: string]: string | number | undefined;
}
type Builder = (scope: Scope, f: QueryInput, p: Params, locale: string) => string;

const EXPORT = (y = 'y') => `(${y}.booking_line_id IS NOT NULL OR ${y}.status IN ('export_full','stuffed_awaiting_ship','empty_for_stuffing'))`;
const SIZE = (iso: string) => `CASE left(${iso}, 1) WHEN '2' THEN '20''' WHEN '4' THEN '40''' WHEN 'L' THEN '45''' END`;
const NAME = (c: string) => `COALESCE(${c}.trade_name, ${c}.legal_name)`;
const DAYS = (a: string, b = 'now()') => `round((extract(epoch FROM (COALESCE(${b}, now()) - ${a})) / 86400)::numeric, 1)`;
const like = (p: Params, q: string) => p.add(`%${q.replace(/[\\%_]/g, (m) => `\\${m}`).toUpperCase()}%`);
const day = (p: Params, v: string) => p.add(v);

/** Documentos do contêiner: etapas mais recentes, declaração principal, dono e despachante. */
const DOC_LATERAL = (y = 'y') => `LEFT JOIN LATERAL (
    SELECT max(d.presence_at) AS presence_at, max(d.presence_ref) AS presence_ref, max(d.registered_at) AS registered_at,
           max(d.averbacao_at) AS averbacao_at, max(d.cleared_at) AS cleared_at, max(d.delivered_at) AS delivered_at,
           (array_agg(d.channel ORDER BY d.registered_at DESC NULLS LAST) FILTER (WHERE d.channel IS NOT NULL))[1] AS channel,
           (array_agg(d.doc_type || ' ' || d.number ORDER BY (d.doc_type IN ('BL','HBL','CE','CTAC')), d.created_at DESC))[1] AS document,
           (array_agg(COALESCE(cc.trade_name, cc.legal_name, d.consignee_name) ORDER BY d.created_at DESC) FILTER (WHERE COALESCE(cc.legal_name, d.consignee_name) IS NOT NULL))[1] AS client,
           (array_agg(COALESCE(cc.cnpj, d.consignee_cnpj) ORDER BY d.created_at DESC) FILTER (WHERE COALESCE(cc.cnpj, d.consignee_cnpj) IS NOT NULL))[1] AS client_cnpj,
           (array_agg(COALESCE(bk.trade_name, bk.legal_name) ORDER BY d.created_at DESC) FILTER (WHERE bk.id IS NOT NULL))[1] AS broker,
           max(u.gross_weight_kg) AS doc_weight
      FROM customs_document_units u
      JOIN customs_documents d ON d.id = u.document_id AND d.cancelled_at IS NULL
      LEFT JOIN companies cc ON cc.id = d.consignee_company_id
      LEFT JOIN companies bk ON bk.id = d.broker_company_id
     WHERE u.tenant_id = ${y}.tenant_id AND u.container_number = ${y}.container_number
       AND (d.vessel_visit_id IS NULL OR ${y}.vessel_visit_id IS NULL OR d.vessel_visit_id = ${y}.vessel_visit_id)) dec ON true`;

/** Navio, linha, booking e exportador do contêiner. */
const YARD_JOINS = `
  LEFT JOIN vessel_visits v ON v.id = y.vessel_visit_id
  LEFT JOIN vessels vs ON vs.id = v.vessel_id
  LEFT JOIN companies ln ON ln.id = v.shipping_line_id
  LEFT JOIN booking_lines bl ON bl.id = y.booking_line_id
  LEFT JOIN bookings b ON b.id = bl.booking_id
  LEFT JOIN companies sc ON sc.id = b.shipper_company_id
  LEFT JOIN storage_units su ON su.id = y.storage_unit_id`;

function textOn(p: Params, q: string, cols: string[]): string | null {
  if (!q) return null;
  const v = like(p, q);
  return `(${cols.map((c) => `upper(${c}) LIKE ${v}`).join(' OR ')})`;
}
const and = (conds: (string | null)[]) => conds.filter(Boolean).join(' AND ') || 'true';

const stock: Builder = (scope, f, p) => {
  const exp = f.tab === 'export';
  return `SELECT y.container_number AS "container", y.iso_type AS "isoType", ${SIZE('y.iso_type')} AS "size", y.is_full AS "full",
      COALESCE(dec.client, ${NAME('sc')}, b.shipper_name) AS "client", COALESCE(dec.client_cnpj, sc.cnpj) AS "clientCnpj",
      y.bl_number AS "bl", b.booking_number AS "booking", dec.document AS "document",
      vs.name AS "vessel", ${exp ? 'v.voyage_out' : 'v.voyage_in'} AS "voyage", y.arrived_at AS "arrivedAt", y.handling_regime AS "regime",
      ${DAYS('y.arrived_at')} AS "dwellDays", su.code AS "position", y.gross_weight_kg AS "grossKg", y.seal_number AS "seal",
      EXISTS (SELECT 1 FROM cargo_holds h WHERE h.tenant_id = y.tenant_id AND h.active AND h.container_number = y.container_number) AS "hold",
      ${NAME('ln')} AS "line"
    FROM yard_inventory y ${YARD_JOINS} ${DOC_LATERAL()}
   WHERE ${and([
     'y.departed_at IS NULL',
     exp ? EXPORT() : `NOT ${EXPORT()}`,
     f.state === 'full' ? 'y.is_full' : f.state === 'empty' ? 'NOT y.is_full' : null,
     containerVisible(scope, p),
     clientFilter(scope, f.client, p),
     textOn(p, f.q, ['y.container_number', 'y.bl_number', 'b.booking_number', 'dec.document']),
   ])}`;
};

const tracking: Builder = (scope, f, p) => `SELECT y.container_number AS "container", vs.name AS "vessel", v.voyage_in AS "voyage",
      COALESCE(dec.client, ${NAME('sc')}, b.shipper_name) AS "client", y.bl_number AS "bl", dec.document AS "document",
      y.arrived_at AS "arrivedAt", dec.presence_at AS "presenceAt", dec.presence_ref AS "presenceRef", dec.registered_at AS "registeredAt",
      dec.averbacao_at AS "averbacaoAt", dec.cleared_at AS "clearedAt", dec.channel AS "channel",
      (SELECT min(s.starts_at) FROM appointment_items ai JOIN appointments a ON a.id = ai.appointment_id JOIN time_slots s ON s.id = a.slot_id
        WHERE ai.tenant_id = y.tenant_id AND ai.container_number = y.container_number AND a.status NOT IN ('cancelled','rejected')
          AND s.starts_at >= y.arrived_at - interval '30 days') AS "appointment",
      y.departed_at AS "departedAt",
      (dec.doc_weight IS NOT NULL AND y.gross_weight_kg IS NOT NULL AND abs(y.gross_weight_kg - dec.doc_weight) > dec.doc_weight * 0.10) AS "weightDiff"
    FROM yard_inventory y ${YARD_JOINS} ${DOC_LATERAL()}
   WHERE ${and([
     f.where === 'inside' ? 'y.departed_at IS NULL' : f.where === 'delivered' ? 'y.departed_at IS NOT NULL' : null,
     f.from ? `y.arrived_at >= ${day(p, f.from)}::date` : null,
     f.to ? `y.arrived_at < ${day(p, f.to)}::date + 1` : null,
     containerVisible(scope, p),
     clientFilter(scope, f.client, p),
     textOn(p, f.q, ['y.container_number', 'y.bl_number', 'dec.document']),
   ])}`;

const cargo: Builder = (scope, f, p) => {
  const client = f.client ? p.add(f.client) : null;
  if (client && scope.profile === 'customs_broker' && !scope.clients.some((c) => c.id === f.client)) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
  return `SELECT ${NAME('cc')} AS "client", COALESCE(cc.cnpj, d.consignee_cnpj) AS "clientCnpj", fa.code AS "facility",
      d.doc_type AS "docType", d.number AS "document",
      CASE WHEN pd.doc_type IN ('BL','CE') THEN pd.number END AS "master", CASE WHEN d.doc_type = 'HBL' THEN d.number END AS "house",
      vs.name AS "vessel", v.voyage_in AS "voyage", v.ata AS "berthedAt", d.regime AS "regime",
      (SELECT count(*) FROM customs_document_units u WHERE u.document_id = d.id)::int AS "units",
      (SELECT string_agg(u.container_number, ' ' ORDER BY u.container_number) FROM customs_document_units u WHERE u.document_id = d.id) AS "containers",
      ${NAME('bk')} AS "broker", d.presence_at AS "presenceAt", d.registered_at AS "registeredAt", d.averbacao_at AS "averbacaoAt",
      d.cleared_at AS "clearedAt", d.channel AS "channel", d.delivered_at AS "deliveredAt", d.cif_value_usd AS "cifUsd",
      (SELECT sum(COALESCE(u.packages, l.packages_total)) FROM customs_document_units u LEFT JOIN cargo_lots l ON l.id = u.cargo_lot_id WHERE u.document_id = d.id)::int AS "packages",
      (SELECT sum(COALESCE(u.gross_weight_kg, l.gross_weight_kg)) FROM customs_document_units u LEFT JOIN cargo_lots l ON l.id = u.cargo_lot_id WHERE u.document_id = d.id) AS "weightKg",
      (SELECT string_agg(DISTINCT l.description, '; ') FROM customs_document_units u JOIN cargo_lots l ON l.id = u.cargo_lot_id WHERE u.document_id = d.id) AS "goods",
      EXISTS (SELECT 1 FROM cargo_holds h JOIN customs_document_units u ON u.container_number = h.container_number
               WHERE u.document_id = d.id AND h.tenant_id = d.tenant_id AND h.active) AS "hold",
      d.created_at AS "createdAt"
    FROM customs_documents d
    LEFT JOIN customs_documents pd ON pd.id = d.parent_id
    LEFT JOIN companies cc ON cc.id = d.consignee_company_id
    LEFT JOIN companies bk ON bk.id = d.broker_company_id
    LEFT JOIN facilities fa ON fa.id = d.facility_id
    LEFT JOIN vessel_visits v ON v.id = d.vessel_visit_id
    LEFT JOIN vessels vs ON vs.id = v.vessel_id
   WHERE ${and([
     'd.cancelled_at IS NULL',
     docVisible(scope, p),
     client ? `d.consignee_company_id = ${client}` : null,
     f.regime === 'FCL' || f.regime === 'LCL' ? `d.regime = ${p.add(f.regime)}` : null,
     f.from ? `d.created_at >= ${day(p, f.from)}::date` : null,
     f.to ? `d.created_at < ${day(p, f.to)}::date + 1` : null,
     textOn(p, f.q, ['d.number', 'pd.number', `${NAME('cc')}`, `(SELECT string_agg(u.container_number, ' ') FROM customs_document_units u WHERE u.document_id = d.id)`]),
   ])}`;
};

/** Estoque do despachante: contêineres e lotes de carga solta dos documentos que ele vê. */
const brokerStock: Builder = (scope, f, p) => {
  if (f.client && scope.profile === 'customs_broker' && !scope.clients.some((c) => c.id === f.client)) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
  const vis = docVisible(scope, p);
  const client = f.client ? p.add(f.client) : null;
  const period = (col: string) => and([f.from ? `${col} >= ${day(p, f.from)}::date` : null, f.to ? `${col} < ${day(p, f.to)}::date + 1` : null]);
  const docs = `SELECT d.id, d.tenant_id, d.doc_type, d.number, d.vessel_visit_id, ${NAME('cc')} AS client,
                       CASE WHEN pd.doc_type IN ('BL','CE') THEN pd.number END AS master, CASE WHEN d.doc_type = 'HBL' THEN d.number END AS house
                  FROM customs_documents d LEFT JOIN customs_documents pd ON pd.id = d.parent_id LEFT JOIN companies cc ON cc.id = d.consignee_company_id
                 WHERE d.cancelled_at IS NULL AND ${vis} ${client ? `AND d.consignee_company_id = ${client}` : ''}`;
  return `SELECT * FROM (
      SELECT DISTINCT ON (y.id) k.client AS "client", 'container' AS "kind", y.container_number AS "unit", ${SIZE('y.iso_type')} AS "size",
             vs.name AS "vessel", v.voyage_in AS "voyage", k.master AS "master", k.house AS "house", k.doc_type || ' ' || k.number AS "document",
             y.arrived_at AS "arrivedAt", NULL::text AS "goods", NULL::text AS "packaging", NULL::int AS "packages", y.gross_weight_kg AS "weightKg",
             NULL::text AS "imo", y.departed_at AS "departedAt", ${DAYS('y.arrived_at', 'y.departed_at')} AS "dwellDays"
        FROM (${docs}) k
        JOIN customs_document_units u ON u.document_id = k.id AND u.container_number IS NOT NULL
        JOIN yard_inventory y ON y.tenant_id = k.tenant_id AND y.container_number = u.container_number
             AND (k.vessel_visit_id IS NULL OR y.vessel_visit_id IS NULL OR k.vessel_visit_id = y.vessel_visit_id)
        LEFT JOIN vessel_visits v ON v.id = y.vessel_visit_id LEFT JOIN vessels vs ON vs.id = v.vessel_id
       WHERE ${and([f.state === 'inside' ? 'y.departed_at IS NULL' : null, period('y.arrived_at')])}
      UNION ALL
      SELECT k.client, 'lot', l.lot_number, NULL, vs.name, v.voyage_in, k.master, k.house, k.doc_type || ' ' || k.number,
             l.received_at, l.description, l.packaging, l.packages_on_hand, l.gross_weight_kg, l.imo_class,
             CASE WHEN l.status = 'out' THEN l.updated_at END, ${DAYS('l.received_at', "CASE WHEN l.status = 'out' THEN l.updated_at END")}
        FROM (${docs}) k
        JOIN customs_document_units u ON u.document_id = k.id AND u.cargo_lot_id IS NOT NULL
        JOIN cargo_lots l ON l.id = u.cargo_lot_id
        LEFT JOIN vessel_visits v ON v.id = k.vessel_visit_id LEFT JOIN vessels vs ON vs.id = v.vessel_id
       WHERE ${and([f.state === 'inside' ? `l.status <> 'out'` : null, period('l.received_at')])}
    ) s WHERE ${textOn(p, f.q, ['s."unit"', 's."document"', 's."client"', 'COALESCE(s."master", \'\')']) ?? 'true'}`;
};

/** Caminhões ligados à carga que a pessoa vê (pelo contêiner, BL, booking ou documento do item). */
const trucks: Builder = (scope, f, p, locale) => {
  let vis = 'true';
  if (!scope.all) {
    if (scope.profile === 'shipping_line') vis = `ai.shipping_line_id = ${p.add(scope.companyId)}`;
    else {
      const dv = docVisible(scope, p);
      const c = scope.profile === 'cargo_owner' ? p.add(scope.companyId) : null;
      vis = `(EXISTS (SELECT 1 FROM customs_documents d LEFT JOIN customs_document_units u ON u.document_id = d.id
                       WHERE d.tenant_id = ai.tenant_id AND d.cancelled_at IS NULL AND ${dv}
                         AND (u.container_number = ai.container_number OR d.number IN (ai.bl_number, ai.customs_doc_number)))
              ${c ? `OR EXISTS (SELECT 1 FROM bookings b WHERE b.tenant_id = ai.tenant_id AND b.booking_number = ai.booking_number AND b.shipper_company_id = ${c})` : ''})`;
    }
  }
  const loc = p.add(locale);
  return `SELECT tv.vehicle_plate AS "plate", tv.trailer_plate AS "trailer", dr.full_name AS "driver", dr.cnh_number AS "cnh",
      ${NAME('co')} AS "carrier", a.reference AS "reference", ai.container_number AS "container", COALESCE(ai.bl_number, ai.booking_number) AS "blBooking",
      COALESCE(ot.name_i18n ->> ${loc}, ot.name) AS "operation", tv.pre_gate_at AS "preGateAt", tv.gate_in_at AS "gateInAt",
      CASE WHEN tv.pre_gate_at IS NOT NULL AND tv.gate_in_at IS NOT NULL THEN round(extract(epoch FROM tv.gate_in_at - tv.pre_gate_at) / 60)::int END AS "betweenGates",
      tv.gate_out_at AS "gateOutAt",
      round(extract(epoch FROM COALESCE(tv.gate_out_at, now()) - COALESCE(tv.pre_gate_at, tv.gate_in_at)) / 60)::int AS "stayMin"
    FROM truck_visits tv
    JOIN appointments a ON a.id = tv.appointment_id
    JOIN LATERAL (SELECT * FROM appointment_items x WHERE x.appointment_id = a.id ORDER BY x.container_number NULLS LAST LIMIT 1) ai ON true
    LEFT JOIN operation_types ot ON ot.id = ai.operation_type_id
    LEFT JOIN drivers dr ON dr.id = tv.driver_id
    LEFT JOIN companies co ON co.id = COALESCE(tv.company_id, a.company_id)
   WHERE ${and([
     'COALESCE(tv.pre_gate_at, tv.gate_in_at) IS NOT NULL',
     f.direction === 'export' ? `ot.code IN ('EXP_FULL','EMPTY_PICKUP','BREAKBULK_IN','CFS_STUFF')` : f.direction === 'import' ? `ot.code IN ('IMP_FULL','EMPTY_RETURN','BREAKBULK_OUT','CFS_UNSTUFF')` : null,
     f.where === 'inside' ? 'tv.gate_out_at IS NULL' : f.where === 'left' ? 'tv.gate_out_at IS NOT NULL' : null,
     f.from ? `COALESCE(tv.pre_gate_at, tv.gate_in_at) >= ${day(p, f.from)}::date` : null,
     f.to ? `COALESCE(tv.pre_gate_at, tv.gate_in_at) < ${day(p, f.to)}::date + 1` : null,
     vis,
     textOn(p, f.q, ['tv.vehicle_plate', 'ai.container_number', 'ai.bl_number', 'ai.booking_number', 'a.reference', 'dr.cnh_number']),
   ])}`;
};

const appointments: Builder = (scope, f, p, locale) => {
  if (!scope.all) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
  const loc = p.add(locale);
  return `SELECT a.reference AS "reference", s.starts_at AS "slot", a.status AS "status", ${NAME('co')} AS "carrier",
      ve.plate AS "plate", dr.full_name AS "driver", COALESCE(ot.name_i18n ->> ${loc}, ot.name) AS "operation",
      ai.container_number AS "container", COALESCE(ai.customs_doc_type || ' ' || ai.customs_doc_number, ai.bl_number, ai.booking_number) AS "document",
      tv.gate_in_at AS "gateInAt", tv.gate_out_at AS "gateOutAt"
    FROM appointments a
    JOIN time_slots s ON s.id = a.slot_id
    LEFT JOIN LATERAL (SELECT * FROM appointment_items x WHERE x.appointment_id = a.id ORDER BY x.container_number NULLS LAST LIMIT 1) ai ON true
    LEFT JOIN operation_types ot ON ot.id = ai.operation_type_id
    LEFT JOIN companies co ON co.id = a.company_id
    LEFT JOIN vehicles ve ON ve.id = a.vehicle_id
    LEFT JOIN drivers dr ON dr.id = a.driver_id
    LEFT JOIN LATERAL (SELECT gate_in_at, gate_out_at FROM truck_visits t WHERE t.appointment_id = a.id ORDER BY t.created_at DESC LIMIT 1) tv ON true
   WHERE ${and([
     f.status === 'open' ? `a.status IN ('requested','confirmed','pending_release','en_route','arrived','in_process')` : f.status === 'done' ? `a.status IN ('completed','no_show','cancelled','rejected')` : null,
     f.from ? `s.starts_at >= ${day(p, f.from)}::date` : null,
     f.to ? `s.starts_at < ${day(p, f.to)}::date + 1` : null,
     textOn(p, f.q, ['a.reference', 've.plate', 'ai.container_number', 'ai.customs_doc_number', 'ai.bl_number', 'ai.booking_number']),
   ])}`;
};

const discharge: Builder = (scope, f, p) => {
  if (!f.visit) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { visit: 'validation.required' });
  return `SELECT y.container_number AS "container", ${SIZE('y.iso_type')} AS "size", y.is_full AS "full", y.bl_number AS "bl",
      dec.presence_ref AS "presenceRef", COALESCE(dec.client, ${NAME('sc')}) AS "client", y.handling_regime AS "regime", y.seal_number AS "seal",
      y.gross_weight_kg AS "grossKg",
      (SELECT string_agg(dr.location_on_unit || ' ' || dr.damage_type, '; ') FROM damage_reports dr WHERE dr.tenant_id = y.tenant_id AND dr.container_number = y.container_number
          AND dr.reported_at >= y.arrived_at - interval '1 day') AS "damage",
      y.arrived_at AS "arrivedAt"
    FROM yard_inventory y ${YARD_JOINS} ${DOC_LATERAL()}
   WHERE ${and([`y.vessel_visit_id = ${p.add(f.visit)}::uuid`, `NOT ${EXPORT()}`, containerVisible(scope, p), textOn(p, f.q, ['y.container_number', 'y.bl_number'])])}`;
};

const containers: Builder = (scope, f, p) => {
  const exp = f.tab === 'export';
  return `SELECT y.arrived_at AS "arrivedAt", y.container_number AS "container", y.iso_type AS "isoType", ${SIZE('y.iso_type')} AS "size",
      vs.name AS "vessel", y.bl_number AS "bl", b.booking_number AS "booking", dec.broker AS "broker", dec.presence_ref AS "presenceRef",
      y.seal_number AS "seal",
      (SELECT g.seal_read FROM gate_transactions g WHERE g.tenant_id = y.tenant_id AND g.container_number = y.container_number AND g.seal_read IS NOT NULL
          AND g.processed_at >= y.arrived_at - interval '1 day' ORDER BY g.processed_at LIMIT 1) AS "sealRead",
      y.gross_weight_kg AS "grossKg", y.departed_at AS "departedAt"
    FROM yard_inventory y ${YARD_JOINS} ${DOC_LATERAL()}
   WHERE ${and([
     exp ? EXPORT() : `NOT ${EXPORT()}`,
     f.from ? `y.arrived_at >= ${day(p, f.from)}::date` : null,
     f.to ? `y.arrived_at < ${day(p, f.to)}::date + 1` : null,
     containerVisible(scope, p),
     clientFilter(scope, f.client, p),
     textOn(p, f.q, ['y.container_number', 'y.bl_number', 'b.booking_number']),
   ])}`;
};

const deadline: Builder = (_scope, f, p) => `SELECT vs.name AS "vessel", COALESCE(v.voyage_out, v.voyage_in) AS "voyage", ${NAME('ln')} AS "line",
      ba.name AS "berth", v.eta AS "eta", v.etb AS "etb", v.etd AS "etd", v.begin_receive_at AS "beginReceive", v.dry_cutoff_at AS "dryCutoff",
      v.reefer_cutoff_at AS "reeferCutoff", v.vgm_cutoff_at AS "vgmCutoff", v.doc_cutoff_at AS "docCutoff", v.hazard_cutoff_at AS "hazardCutoff",
      CASE WHEN v.atd IS NOT NULL OR v.phase IN ('departed','closed','archived','complete') THEN 'departed'
           WHEN v.ata IS NOT NULL OR v.phase IN ('arrived','working') THEN 'berthed'
           WHEN v.dry_cutoff_at IS NOT NULL AND v.dry_cutoff_at < now() THEN 'closed'
           WHEN v.begin_receive_at IS NOT NULL AND v.begin_receive_at <= now() THEN 'receiving'
           ELSE 'expected' END AS "status"
    FROM vessel_visits v
    JOIN vessels vs ON vs.id = v.vessel_id
    LEFT JOIN companies ln ON ln.id = v.shipping_line_id
    LEFT JOIN facility_areas ba ON ba.id = v.berth_area_id
   WHERE ${and([
     "NOT v.no_client_access AND v.phase <> 'canceled'",
     f.phase === 'upcoming' ? `v.atd IS NULL AND COALESCE(v.etd, v.eta) >= now() - interval '1 day'` : f.phase === 'berthed' ? `v.ata IS NOT NULL AND v.atd IS NULL` : f.phase === 'departed' ? `v.atd IS NOT NULL AND v.atd >= now() - interval '30 days'` : null,
     textOn(p, f.q, ['vs.name', 'v.voyage_in', 'v.voyage_out', `${NAME('ln')}`]),
   ])}`;

// ---------------------------------------------------------------------
// Fase 5: armador, operador logístico e TRA
// ---------------------------------------------------------------------
const company = (scope: Scope, p: Params) => p.add(scope.companyId);
/** Navio da linha: operado por ela ou com viagem joint dela. */
const lineVisit = (scope: Scope, p: Params, v = 'v') => {
  if (scope.all) return 'true';
  const c = company(scope, p);
  return `(${v}.shipping_line_id = ${c} OR EXISTS (SELECT 1 FROM vessel_visit_joints j WHERE j.vessel_visit_id = ${v}.id AND j.line_company_id = ${c}))`;
};
const onlyProfiles = (scope: Scope, ...profiles: string[]) => {
  if (!scope.all && scope.profile !== 'staff' && !profiles.includes(scope.profile)) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
};
const SITUATION = `CASE WHEN v.atd IS NOT NULL OR v.phase IN ('departed','closed','archived','complete') THEN 'departed'
           WHEN v.start_work_at IS NOT NULL THEN 'berthed'
           WHEN v.ata IS NOT NULL THEN 'atBar'
           ELSE 'expected' END`;

/** Monitoramento de recebimento de exportação, CBR (slot per line) e base do roll over. */
const vessels: Builder = (_scope, f, p) => `SELECT v.visit_ref AS "visitRef", vs.name AS "vessel", COALESCE(v.voyage_out, v.voyage_in) AS "voyage", ${NAME('ln')} AS "line",
      (SELECT string_agg(${NAME('jc')} || ' ' || j.joint_voyage, ', ' ORDER BY jc.legal_name) FROM vessel_visit_joints j JOIN companies jc ON jc.id = j.line_company_id
        WHERE j.vessel_visit_id = v.id) AS "joint",
      v.eta AS "eta", v.ata AS "ata", v.etb AS "etb", v.start_work_at AS "workStart", v.etd AS "etd", v.atd AS "atd",
      (SELECT count(*) FROM yard_inventory y WHERE y.vessel_visit_id = v.id AND y.departed_at IS NULL AND ${EXPORT()})::int AS "planLoad",
      (SELECT count(*) FROM yard_inventory y WHERE y.vessel_visit_id = v.id AND NOT ${EXPORT()})::int AS "planDischarge",
      ba.name AS "berth", COALESCE(sv.code, v.service_code_legacy) AS "service", ${SITUATION} AS "situation"
    FROM vessel_visits v
    JOIN vessels vs ON vs.id = v.vessel_id
    LEFT JOIN companies ln ON ln.id = v.shipping_line_id
    LEFT JOIN facility_areas ba ON ba.id = v.berth_area_id
    LEFT JOIN shipping_services sv ON sv.id = v.service_id
   WHERE ${and([
     "NOT v.no_client_access AND v.phase <> 'canceled'",
     f.phase === 'upcoming' ? `v.atd IS NULL AND COALESCE(v.etd, v.eta) >= now() - interval '1 day'` : f.phase === 'berthed' ? `v.ata IS NOT NULL AND v.atd IS NULL` : f.phase === 'departed' ? `v.atd IS NOT NULL AND v.atd >= now() - interval '30 days'` : null,
     textOn(p, f.q, ['vs.name', 'v.voyage_in', 'v.voyage_out', 'v.visit_ref', NAME('ln'), `(SELECT string_agg(j.joint_voyage, ' ') FROM vessel_visit_joints j WHERE j.vessel_visit_id = v.id)`]),
   ])}`;

/** Exportação que ficou no terminal depois que o navio saiu (aguardando transferência / roll over). */
const awaitingTransfer: Builder = (scope, f, p) => {
  onlyProfiles(scope, 'shipping_line');
  return `SELECT y.container_number AS "container", b.booking_number AS "booking", ${NAME('ln2')} AS "line", COALESCE(${NAME('sc')}, b.shipper_name) AS "exporter",
      COALESCE(bl.pod_unlocode, b.pod_unlocode) AS "pod", b.fnd_unlocode AS "fnd", y.iso_type AS "isoType", COALESCE(y.vgm_kg, y.gross_weight_kg) AS "grossKg",
      vs.name AS "vessel", v.voyage_out AS "voyage", y.arrived_at AS "arrivedAt", y.handling_regime AS "regime", ${DAYS('y.arrived_at')} AS "dwellDays"
    FROM yard_inventory y ${YARD_JOINS}
    LEFT JOIN companies ln2 ON ln2.id = COALESCE(b.shipping_line_id, v.shipping_line_id)
   WHERE ${and([
     'y.departed_at IS NULL',
     EXPORT(),
     `(v.atd IS NOT NULL OR v.phase IN ('departed','closed','archived','complete'))`,
     containerVisible(scope, p),
     textOn(p, f.q, ['y.container_number', 'b.booking_number']),
   ])}`;
};

/** Monitoramento de embarque e descarga de um navio. */
const loadDischarge: Builder = (scope, f, p) => {
  onlyProfiles(scope, 'shipping_line');
  if (!f.visit) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { visit: 'validation.required' });
  const load = f.tab === 'load';
  const tvCol = load ? 'y.in_truck_visit_id' : 'y.out_truck_visit_id';
  return `SELECT y.container_number AS "container", y.iso_type AS "isoType", y.is_full AS "full", COALESCE(y.vgm_kg, y.gross_weight_kg) AS "grossKg",
      y.arrived_at AS "arrivedAt", y.departed_at AS "departedAt", ${NAME('tc')} AS "carrier", dr.full_name AS "driver",
      concat_ws(' / ', tv.vehicle_plate, tv.trailer_plate) AS "plates", ${NAME('ln')} AS "line"
    FROM yard_inventory y ${YARD_JOINS}
    LEFT JOIN truck_visits tv ON tv.id = ${tvCol}
    LEFT JOIN drivers dr ON dr.id = tv.driver_id
    LEFT JOIN companies tc ON tc.id = tv.company_id
   WHERE ${and([
     `y.vessel_visit_id = ${p.add(f.visit)}::uuid`,
     load ? EXPORT() : `NOT ${EXPORT()}`,
     f.state === 'full' ? 'y.is_full' : f.state === 'empty' ? 'NOT y.is_full' : null,
     containerVisible(scope, p),
     textOn(p, f.q, ['y.container_number', 'tv.vehicle_plate']),
   ])}`;
};

/** Relatório de avarias (e avarias de transbordo, por navio). */
const damages: Builder = (scope, f, p) => {
  onlyProfiles(scope, 'shipping_line');
  return `SELECT dr.reported_at AS "reportedAt", dr.container_number AS "container", CASE WHEN dr.wagon_id IS NOT NULL THEN 'rail' ELSE 'road' END AS "modal",
      y.is_full AS "full", dr.damage_type AS "damageType", dr.location_on_unit AS "location", dr.severity AS "severity", dr.notes AS "notes",
      vs.name AS "vessel", COALESCE(v.voyage_in, v.voyage_out) AS "voyage"
    FROM damage_reports dr
    JOIN LATERAL (SELECT * FROM yard_inventory y0 WHERE y0.tenant_id = dr.tenant_id AND y0.container_number = dr.container_number
                    AND y0.arrived_at <= dr.reported_at + interval '1 day' ORDER BY y0.arrived_at DESC LIMIT 1) y ON true
    ${YARD_JOINS}
   WHERE ${and([
     'dr.container_number IS NOT NULL',
     f.visit ? `y.vessel_visit_id = ${p.add(f.visit)}::uuid` : null,
     f.state === 'full' ? 'y.is_full' : f.state === 'empty' ? 'NOT y.is_full' : null,
     f.modal === 'rail' ? 'dr.wagon_id IS NOT NULL' : f.modal === 'road' ? 'dr.wagon_id IS NULL' : null,
     f.from ? `dr.reported_at >= ${day(p, f.from)}::date` : null,
     f.to ? `dr.reported_at < ${day(p, f.to)}::date + 1` : null,
     containerVisible(scope, p),
     textOn(p, f.q, ['dr.container_number', 'dr.damage_type']),
   ])}`;
};

/** Performance de navios (MPH): movimentos do pátio no período de operação. */
const vesselPerformance: Builder = (scope, f, p) => {
  onlyProfiles(scope, 'shipping_line');
  const operated = f.tab === 'operated';
  return `SELECT * FROM (
    SELECT vs.name AS "vessel", COALESCE(v.voyage_out, v.voyage_in) AS "voyage", ${NAME('ln')} AS "line", ba.name AS "berth",
      v.start_work_at AS "workStart", v.end_work_at AS "workEnd",
      round((extract(epoch FROM COALESCE(v.end_work_at, now()) - v.start_work_at) / 3600)::numeric, 1) AS "hours",
      ((SELECT count(*) FROM yard_inventory y WHERE y.vessel_visit_id = v.id AND NOT ${EXPORT()} AND y.arrived_at >= v.start_work_at)
       + (SELECT count(*) FROM yard_inventory y WHERE y.vessel_visit_id = v.id AND ${EXPORT()} AND y.departed_at >= v.start_work_at
            AND y.out_truck_visit_id IS NULL AND y.out_train_wagon_id IS NULL))::int AS "moves"
    FROM vessel_visits v
    JOIN vessels vs ON vs.id = v.vessel_id
    LEFT JOIN companies ln ON ln.id = v.shipping_line_id
    LEFT JOIN facility_areas ba ON ba.id = v.berth_area_id
   WHERE ${and([
     'v.start_work_at IS NOT NULL',
     operated ? 'v.end_work_at IS NOT NULL' : 'v.end_work_at IS NULL',
     lineVisit(scope, p),
     f.from ? `v.start_work_at >= ${day(p, f.from)}::date` : null,
     f.to ? `v.start_work_at < ${day(p, f.to)}::date + 1` : null,
     textOn(p, f.q, ['vs.name', 'v.voyage_in', 'v.voyage_out']),
   ])}) x CROSS JOIN LATERAL (SELECT CASE WHEN x."hours" > 0 THEN round(x."moves" / x."hours", 1) END AS "mph") m`;
};

/** Bookings processados e crítica de processamento (COPARN recebido por EDI). */
const bookingEdi: Builder = (scope, f, p) => {
  onlyProfiles(scope, 'shipping_line');
  let vis = 'true';
  if (!scope.all && scope.profile !== 'staff') {
    const c = company(scope, p);
    vis = `(b.shipping_line_id = ${c} OR ep.company_id = ${c})`;
  }
  return `SELECT COALESCE(ef.received_at, ef.created_at) AS "receivedAt", COALESCE(b.booking_number, m.business_key) AS "booking", m.action AS "action",
      CASE WHEN m.result = 'ok' THEN 'ok' ELSE 'error' END AS "result", m.summary AS "summary", ef.file_name AS "file"
    FROM edi_messages m
    JOIN edi_files ef ON ef.id = m.edi_file_id
    LEFT JOIN edi_partners ep ON ep.id = ef.partner_id
    LEFT JOIN bookings b ON b.id = m.booking_id
   WHERE ${and([
     "m.message_type = 'COPARN'",
     vis,
     f.result === 'ok' ? "m.result = 'ok'" : f.result === 'error' ? "m.result <> 'ok'" : null,
     f.from ? `COALESCE(ef.received_at, ef.created_at) >= ${day(p, f.from)}::date` : null,
     f.to ? `COALESCE(ef.received_at, ef.created_at) < ${day(p, f.to)}::date + 1` : null,
     textOn(p, f.q, ['COALESCE(b.booking_number, m.business_key)', 'ef.file_name']),
   ])}`;
};

/** Liberações de vazios no SAV: devoluções e retiradas da linha. */
const emptyReleases: Builder = (scope, f, p, locale) => {
  onlyProfiles(scope, 'shipping_line');
  const loc = p.add(locale);
  let vis = 'true';
  if (!scope.all && scope.profile !== 'staff') {
    const c = company(scope, p);
    vis = `(ai.shipping_line_id = ${c} OR EXISTS (SELECT 1 FROM bookings b WHERE b.tenant_id = ai.tenant_id AND b.booking_number = ai.booking_number AND b.shipping_line_id = ${c}))`;
  }
  return `SELECT s.starts_at AS "startsAt", a.reference AS "reference", COALESCE(ot.name_i18n ->> ${loc}, ot.name) AS "operation", ai.container_number AS "container",
      ai.booking_number AS "booking", ${NAME('co')} AS "carrier", ve.plate AS "plate", a.status AS "status"
    FROM appointment_items ai
    JOIN appointments a ON a.id = ai.appointment_id
    JOIN time_slots s ON s.id = a.slot_id
    JOIN operation_types ot ON ot.id = ai.operation_type_id
    LEFT JOIN companies co ON co.id = a.company_id
    LEFT JOIN vehicles ve ON ve.id = a.vehicle_id
   WHERE ${and([
     f.tab === 'export' ? `ot.code = 'EMPTY_PICKUP'` : `ot.code IN ('EMPTY_RETURN','EMPTY_RELEASE')`,
     vis,
     f.from ? `s.starts_at >= ${day(p, f.from)}::date` : null,
     f.to ? `s.starts_at < ${day(p, f.to)}::date + 1` : null,
     textOn(p, f.q, ['a.reference', 'ai.container_number', 'ai.booking_number', 've.plate']),
   ])}`;
};

/** Monitoração do planejamento ferroviário do operador logístico (descarga = trem chegando). */
const railPlanning: Builder = (scope, f, p) => {
  onlyProfiles(scope, 'logistics_operator');
  const vis = scope.all || scope.profile === 'staff' ? 'true' : `rb.company_id = ${company(scope, p)}`;
  return `SELECT tr.train_code AS "train", tr.scheduled_at AS "scheduledAt", COALESCE(rb.booking_number, y.bl_number) AS "document", rb.container_number AS "container",
      COALESCE(rb.iso_type, y.iso_type) AS "isoType", COALESCE(y.vgm_kg, y.gross_weight_kg) AS "grossKg", rb.is_full AS "full", rb.wagon_number AS "wagon",
      vs.name AS "vessel", COALESCE(v.voyage_out, v.voyage_in) AS "voyage", ${NAME('ln')} AS "line", COALESCE(${NAME('sc')}, b.shipper_name) AS "client",
      rb.billing_cnpj AS "billing", rb.service_order AS "serviceOrder", y.seal_number AS "seal",
      CASE WHEN EXISTS (SELECT 1 FROM wagon_loads wl WHERE wl.tenant_id = rb.tenant_id AND wl.container_number = rb.container_number AND wl.status = 'done') THEN 'done'
           WHEN tr.status IN ('planned') THEN 'planned' WHEN tr.status = 'cancelled' THEN 'cancelled' ELSE 'inProgress' END AS "railStatus"
    FROM rail_bookings rb
    JOIN trains tr ON tr.id = rb.train_id
    LEFT JOIN LATERAL (SELECT * FROM yard_inventory y0 WHERE y0.tenant_id = rb.tenant_id AND y0.container_number = rb.container_number ORDER BY y0.arrived_at DESC NULLS LAST LIMIT 1) y ON true
    LEFT JOIN bookings b ON b.tenant_id = rb.tenant_id AND b.booking_number = rb.booking_number
    LEFT JOIN companies sc ON sc.id = b.shipper_company_id
    LEFT JOIN vessel_visits v ON v.id = COALESCE(b.vessel_visit_id, y.vessel_visit_id)
    LEFT JOIN vessels vs ON vs.id = v.vessel_id
    LEFT JOIN companies ln ON ln.id = COALESCE(b.shipping_line_id, v.shipping_line_id)
   WHERE ${and([
     'rb.cancelled_at IS NULL',
     f.tab === 'load' ? `tr.direction = 'outbound'` : `tr.direction = 'inbound'`,
     vis,
     f.from ? `tr.scheduled_at >= ${day(p, f.from)}::date` : null,
     f.to ? `tr.scheduled_at < ${day(p, f.to)}::date + 1` : null,
     textOn(p, f.q, ['tr.train_code', 'rb.container_number', 'rb.booking_number', 'rb.wagon_number']),
   ])}`;
};

/** Contêineres vazios ligados aos bookings de exportação do operador logístico. */
const emptiesForExport: Builder = (scope, f, p) => {
  onlyProfiles(scope, 'logistics_operator');
  let vis = 'true';
  if (!scope.all && scope.profile !== 'staff') {
    const c = company(scope, p);
    const cnpj = p.add(scope.company?.cnpj ?? '-');
    vis = `(b.created_by_company_id = ${c} OR b.shipper_company_id = ${c} OR b.billing_cnpj = ${cnpj})`;
  }
  return `SELECT b.booking_number AS "booking", bl.iso_type AS "bookingType", vs.name AS "vessel", v.voyage_out AS "voyage",
      COALESCE(bl.pod_unlocode, b.pod_unlocode) AS "pod", b.fnd_unlocode AS "fnd", ln.cnpj AS "lineCnpj", ${NAME('ln')} AS "line",
      y.container_number AS "container", y.iso_type AS "isoType", y.arrived_at AS "arrivedAt"
    FROM yard_inventory y
    JOIN booking_lines bl ON bl.id = y.booking_line_id
    JOIN bookings b ON b.id = bl.booking_id
    LEFT JOIN vessel_visits v ON v.id = b.vessel_visit_id
    LEFT JOIN vessels vs ON vs.id = v.vessel_id
    LEFT JOIN companies ln ON ln.id = COALESCE(b.shipping_line_id, v.shipping_line_id)
   WHERE ${and(['y.departed_at IS NULL', 'NOT y.is_full', vis, textOn(p, f.q, ['b.booking_number', 'y.container_number'])])}`;
};

/** CE Mercante TRA: documentos em trânsito para o TRA, por navio ou pelo número (DT/CE). */
const traCe: Builder = (scope, f, p) => {
  onlyProfiles(scope, 'bonded_terminal');
  const vis = scope.all || scope.profile === 'staff' ? 'd.bonded_terminal_company_id IS NOT NULL' : `d.bonded_terminal_company_id = ${company(scope, p)}`;
  return `SELECT d.doc_type AS "docType", d.number AS "number", pd.number AS "ce", vs.name AS "vessel", COALESCE(v.voyage_in, v.voyage_out) AS "voyage",
      COALESCE(${NAME('cc')}, d.consignee_name) AS "client",
      (SELECT string_agg(DISTINCT u.container_number, ' ') FROM customs_document_units u WHERE u.document_id IN (d.id, d.parent_id) AND u.container_number IS NOT NULL) AS "containers",
      d.presence_at AS "presenceAt", d.registered_at AS "registeredAt", d.cleared_at AS "clearedAt", d.delivered_at AS "deliveredAt"
    FROM customs_documents d
    LEFT JOIN customs_documents pd ON pd.id = d.parent_id
    LEFT JOIN vessel_visits v ON v.id = COALESCE(d.vessel_visit_id, pd.vessel_visit_id)
    LEFT JOIN vessels vs ON vs.id = v.vessel_id
    LEFT JOIN companies cc ON cc.id = d.consignee_company_id
   WHERE ${and([
     'd.cancelled_at IS NULL',
     vis,
     f.visit ? `v.id = ${p.add(f.visit)}::uuid` : null,
     textOn(p, f.q, ['d.number', 'pd.number']),
   ])}`;
};

export const BUILDERS: Record<string, Builder> = {
  deadline, stock, tracking, cargo, brokerStock, trucks, appointments, discharge, containers,
  vessels, awaitingTransfer, loadDischarge, damages, vesselPerformance, bookingEdi, emptyReleases, railPlanning, emptiesForExport, traCe,
};

/** Ordenação: só colunas marcadas "sort" na descrição; "-" na frente = decrescente. */
export function orderBy(key: string, sort: string | undefined): string {
  const def = QUERY_DEFS[key];
  const s = sort || def.sort;
  const desc = s.startsWith('-');
  const col = desc ? s.slice(1) : s;
  if (!def.columns.some((c) => c.key === col && (c.sort || col === def.sort.replace('-', '')))) return orderBy(key, def.sort);
  return `"${col}" ${desc ? 'DESC' : 'ASC'} NULLS LAST`;
}
