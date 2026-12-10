/**
 * Outros perfis (fase 5):
 *  - telas de cada perfil (armador, operador logístico, TRA) e quem não vê;
 *  - armador: viagem joint (não no próprio navio, sem repetir) e desbloqueio de frete só dos seus contêineres;
 *  - operador logístico: viagem ferroviária vira trem planejado; agendamento confere booking e repetidos;
 *    cancelar a viagem cancela os agendamentos;
 *  - TRA: conferentes (CPF, validade, repetido), e a equipe vê os de todos;
 *  - CE/DTA com destino ao TRA: cada TRA vê só os seus;
 *  - novas solicitações (roll over, vistoria complementar, enquadramento de escâner) por perfil.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { call, login, STS01, T1, validCpf } from './helpers';

const skip = !process.env.DATABASE_ADMIN_URL && 'defina DATABASE_ADMIN_URL';
let db: Client;
const ck: Record<string, string> = {};
const t0 = new Date().toISOString();
const VISIT = '7e0e2e00-0000-0000-0000-00000000f501';
let atsId = '';
let carrierId = '';

before(async () => {
  if (skip) return;
  db = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await db.connect();
  for (const u of ['armador', 'tra', 'operador', 'importador', 'despachante']) ck[u] = await login(`${u}@docka.dev`);
  ck.ana = await login('ana@docka.dev', { facilityId: STS01 });
  atsId = (await db.query(`SELECT id FROM companies WHERE tenant_id = $1 AND cnpj = '34720246000150'`, [T1])).rows[0].id;
  carrierId = (await db.query(`SELECT id FROM companies WHERE tenant_id = $1 AND company_type = 'rail_operator' ORDER BY cnpj LIMIT 1`, [T1])).rows[0].id;
  // escala de outro armador (Atlântico Sul) para a viagem joint
  await db.query(
    `INSERT INTO vessel_visits (id, tenant_id, facility_id, vessel_id, visit_ref, voyage_in, voyage_out, phase, shipping_line_id, eta, etd)
     SELECT $1, $2, $3, vessel_id, 'E2EJ' || to_char(now(), 'SSMS'), 'E2E1N', 'E2E1S', 'created', $4, now() + interval '3 days', now() + interval '4 days'
       FROM vessel_visits WHERE id = '7e000000-0000-0000-0000-000000000003'
     ON CONFLICT (id) DO NOTHING`,
    [VISIT, T1, STS01, atsId],
  );
});

after(async () => {
  if (skip) return;
  await db.query(`DELETE FROM vessel_visit_joints WHERE vessel_visit_id = $1`, [VISIT]);
  await db.query(`DELETE FROM vessel_visits WHERE id = $1`, [VISIT]);
  await db.query(`DELETE FROM rail_bookings WHERE train_id IN (SELECT id FROM trains WHERE train_code LIKE 'E2E%')`);
  await db.query(`DELETE FROM trains WHERE train_code LIKE 'E2E%'`);
  await db.query(`DELETE FROM company_inspectors WHERE created_at >= $1`, [t0]);
  await db.query(`UPDATE cargo_holds SET active = true, released_at = NULL, released_by = NULL, release_notes = NULL WHERE external_ref = 'DEMO-FRETE-1'`);
  await db.query(`DELETE FROM cargo_holds WHERE external_ref = 'E2E-FRETE'`);
  await db.end();
});

test('cada perfil vê as suas telas', { skip }, async () => {
  const me = async (who: string) => (await call('/external/me', { cookie: ck[who] })).body;
  const arm = await me('armador');
  for (const s of ['vessels', 'joints', 'freightHolds', 'loadDischarge', 'damages', 'vesselPerformance', 'bookingEdi', 'emptyReleases', 'awaitingTransfer']) assert.ok(arm.screens.includes(s), s);
  assert.deepEqual(arm.ops, ['line.ops']);
  const lo = await me('operador');
  assert.equal(lo.profile, 'logistics_operator');
  for (const s of ['railVoyages', 'railBooking', 'railPlanning', 'emptiesForExport', 'vessels']) assert.ok(lo.screens.includes(s), s);
  assert.ok(!lo.screens.includes('joints'));
  const tra = await me('tra');
  assert.equal(tra.profile, 'bonded_terminal');
  assert.ok(tra.screens.includes('traCe') && tra.screens.includes('inspectors'));
  assert.ok(!(await me('importador')).screens.includes('railVoyages'));
  // consultas de outro perfil são recusadas
  assert.equal((await call('/external/queries/traCe', { cookie: ck.armador })).status, 403);
  assert.equal((await call('/external/queries/railPlanning', { cookie: ck.importador })).status, 403);
  assert.equal((await call('/external/ops/joints', { cookie: ck.operador })).status, 403);
  assert.equal((await call('/external/ops/rail', { cookie: ck.armador })).status, 403);
  assert.equal((await call('/external/ops/inspectors', { method: 'POST', cookie: ck.ana, body: { cpf: validCpf(), name: 'Fulano', validUntil: '2099-01-01' } })).status, 403);
});

test('consultas novas respondem para quem tem acesso', { skip }, async () => {
  for (const [who, keys] of [
    ['armador', ['vessels', 'awaitingTransfer', 'damages', 'vesselPerformance', 'bookingEdi', 'emptyReleases']],
    ['operador', ['vessels', 'railPlanning', 'emptiesForExport']],
    ['tra', ['traCe']],
    ['ana', ['vessels', 'railPlanning', 'emptiesForExport', 'traCe']],
  ] as const) {
    for (const k of keys) {
      const r = await call(`/external/queries/${k}`, { cookie: ck[who] });
      assert.equal(r.status, 200, `${who} ${k}: ${JSON.stringify(r.body)}`);
    }
  }
  const visit = '7e000000-0000-0000-0000-000000000001';
  for (const tab of ['discharge', 'load']) assert.equal((await call(`/external/queries/loadDischarge?visit=${visit}&tab=${tab}`, { cookie: ck.armador })).status, 200);
  // joint semeada aparece na coluna do navio
  const v = (await call('/external/queries/vessels?phase=upcoming&q=612S', { cookie: ck.ana })).body;
  assert.ok(v.rows.some((r: any) => String(r.joint ?? '').includes('612A')), JSON.stringify(v.rows[0]));
});

test('armador: viagem joint', { skip }, async () => {
  const list = (await call('/external/ops/joints', { cookie: ck.armador })).body;
  assert.ok(list.visits.some((v: any) => v.id === VISIT), 'escala de outro armador disponível');
  assert.ok(!list.visits.some((v: any) => v.id === '7e000000-0000-0000-0000-000000000002'), 'não o próprio navio');
  const own = await call('/external/ops/joints', { method: 'POST', cookie: ck.armador, body: { vesselVisitId: '7e000000-0000-0000-0000-000000000002', jointVoyage: 'X1' } });
  assert.equal(own.status, 400);
  assert.equal(own.body.fields.vesselVisitId, 'partners.errors.ownVessel');
  const bad = await call('/external/ops/joints', { method: 'POST', cookie: ck.armador, body: { vesselVisitId: VISIT, jointVoyage: 'a b' } });
  assert.equal(bad.body.fields.jointVoyage, 'validation.invalid');
  const ok = await call('/external/ops/joints', { method: 'POST', cookie: ck.armador, body: { vesselVisitId: VISIT, jointVoyage: 'laz01s' } });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  const dup = await call('/external/ops/joints', { method: 'POST', cookie: ck.armador, body: { vesselVisitId: VISIT, jointVoyage: 'LAZ02S' } });
  assert.equal(dup.status, 409);
  const after1 = (await call('/external/ops/joints', { cookie: ck.armador })).body;
  const j = after1.items.find((x: any) => x.visit.id === VISIT);
  assert.equal(j.jointVoyage, 'LAZ01S');
  assert.ok(!after1.visits.some((v: any) => v.id === VISIT));
  // a escala passa a ser do armador nas consultas (joint na coluna) e a busca pela viagem joint encontra
  const q = (await call(`/external/queries/vessels?phase=upcoming&q=LAZ01S`, { cookie: ck.armador })).body;
  assert.ok(q.rows.length >= 1, 'busca pela viagem joint');
  assert.equal((await call(`/external/ops/joints/${j.id}`, { method: 'DELETE', cookie: ck.armador })).status, 200);
  assert.equal((await call(`/external/ops/joints/${j.id}`, { method: 'DELETE', cookie: ck.armador })).status, 404);
});

test('armador: desbloqueio de frete', { skip }, async () => {
  const holds = (await call('/external/ops/freight-holds', { cookie: ck.armador })).body;
  const demo = (await db.query(`SELECT id, container_number FROM cargo_holds WHERE external_ref = 'DEMO-FRETE-1'`)).rows[0];
  assert.ok(demo, 'seed com bloqueio de frete');
  await db.query(`UPDATE cargo_holds SET active = true, released_at = NULL, released_by = NULL WHERE id = $1`, [demo.id]);
  assert.ok(holds.some((h: any) => h.id === demo.id));
  // bloqueio de um contêiner que não é do armador
  const other = (await db.query(
    `SELECT y.container_number, y.facility_id FROM yard_inventory y LEFT JOIN vessel_visits v ON v.id = y.vessel_visit_id
      WHERE y.tenant_id = $1 AND y.departed_at IS NULL AND y.booking_line_id IS NULL AND (v.shipping_line_id IS NULL OR v.shipping_line_id = $2) LIMIT 1`,
    [T1, atsId],
  )).rows[0];
  let foreign: string | null = null;
  if (other) {
    foreign = (await db.query(
      `INSERT INTO cargo_holds (tenant_id, facility_id, container_number, hold_type, source_system, active, applied_at, external_ref)
       VALUES ($1, $2, $3, 'shipping_line', 'e2e', true, now(), 'E2E-FRETE') RETURNING id`,
      [T1, other.facility_id, other.container_number],
    )).rows[0].id;
    assert.equal((await call(`/external/ops/freight-holds/${foreign}/release`, { method: 'POST', cookie: ck.armador, body: {} })).status, 404);
  }
  assert.equal((await call(`/external/ops/freight-holds/${demo.id}/release`, { method: 'POST', cookie: ck.importador, body: {} })).status, 403);
  const r = await call(`/external/ops/freight-holds/${demo.id}/release`, { method: 'POST', cookie: ck.armador, body: { notes: 'Frete pago' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const row = (await db.query(`SELECT active, released_by, release_notes FROM cargo_holds WHERE id = $1`, [demo.id])).rows[0];
  assert.equal(row.active, false);
  assert.equal(row.released_by, 'eeeeeeee-0000-0000-0000-000000000014');
  assert.equal(row.release_notes, 'Frete pago');
  assert.equal((await call(`/external/ops/freight-holds/${demo.id}/release`, { method: 'POST', cookie: ck.armador, body: {} })).status, 409);
});

test('operador logístico: viagem ferroviária e agendamento', { skip }, async () => {
  const opts = (await call('/external/ops/rail', { cookie: ck.operador })).body;
  assert.ok(opts.carriers.length >= 1 && opts.facilities.some((f: any) => f.id === STS01));
  const base = { facilityId: STS01, railCarrierId: carrierId, operation: 'load', scheduledAt: new Date(Date.now() + 2 * 86400000).toISOString(), plannedFull: 3, plannedEmpty: 1, plannedWagons: 2 };
  const none = await call('/external/ops/rail/voyages', { method: 'POST', cookie: ck.operador, body: { ...base, voyage: 'E2E-0', plannedFull: 0, plannedEmpty: 0 } });
  assert.equal(none.body.fields.plannedFull, 'partners.errors.noUnits');
  const past = await call('/external/ops/rail/voyages', { method: 'POST', cookie: ck.operador, body: { ...base, voyage: 'E2E-0', scheduledAt: new Date(Date.now() - 5 * 3600000).toISOString() } });
  assert.equal(past.body.fields.scheduledAt, 'partners.errors.past');
  const code = `E2E-${Date.now() % 100000}`;
  const v = await call('/external/ops/rail/voyages', { method: 'POST', cookie: ck.operador, body: { ...base, voyage: code.toLowerCase() } });
  assert.equal(v.status, 201, JSON.stringify(v.body));
  const train = (await db.query(`SELECT train_code, status, direction, requested_by_company_id, planned_full FROM trains WHERE id = $1`, [v.body.id])).rows[0];
  assert.deepEqual([train.train_code, train.status, train.direction, train.planned_full], [code, 'planned', 'outbound', 3]);
  assert.equal((await call('/external/ops/rail/voyages', { method: 'POST', cookie: ck.operador, body: { ...base, voyage: code } })).status, 409);

  // dois contêineres no pátio e um booking válido (a demonstração muda com a hora do dia)
  const bk = (await db.query(`SELECT booking_number FROM bookings WHERE tenant_id = $1 AND status <> 'cancelled' ORDER BY booking_number LIMIT 1`, [T1])).rows[0].booking_number;
  const exp = (await db.query(
    `SELECT container_number FROM yard_inventory WHERE tenant_id = $1 AND departed_at IS NULL AND container_number IS NOT NULL ORDER BY container_number DESC LIMIT 2`,
    [T1],
  )).rows.map((r, i) => ({ ...r, booking_number: i === 0 ? bk : bk }));
  const units = [
    { container: exp[0].container_number, booking: exp[0].booking_number, isoType: '45G1', tareKg: 3900, full: true, wagon: 'PQD 701', billingCnpj: '61.203.634/0001-36' },
    { container: exp[1].container_number, booking: 'NAOEXISTE', full: true },
    { container: exp[0].container_number, full: true },
  ];
  const fmt = await call('/external/ops/rail/bookings', { method: 'POST', cookie: ck.operador, body: { trainId: v.body.id, units: [{ container: 'XX1', full: false }] } });
  assert.equal(fmt.body.fields['units.0.container'], 'validation.container');
  const bad = await call('/external/ops/rail/bookings', { method: 'POST', cookie: ck.operador, body: { trainId: v.body.id, units } });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.fields['units.1.booking'], 'partners.errors.bookingNotFound');
  assert.equal(bad.body.fields['units.2.container'], 'partners.errors.duplicate');
  const ok = await call('/external/ops/rail/bookings', { method: 'POST', cookie: ck.operador, body: { trainId: v.body.id, units: [units[0], { container: exp[1].container_number, full: true }] } });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.added, 2);
  const again = await call('/external/ops/rail/bookings', { method: 'POST', cookie: ck.operador, body: { trainId: v.body.id, units: [units[0]] } });
  assert.equal(again.body.fields['units.0.container'], 'partners.errors.alreadyBooked');
  const list = (await call(`/external/ops/rail/bookings?trainId=${v.body.id}`, { cookie: ck.operador })).body;
  assert.equal(list.length, 2);
  const first = list.find((b: any) => b.container === exp[0].container_number);
  assert.equal(first.billingCnpj, '61203634000136');
  assert.ok(first.bookingInfo?.line, 'dados do booking');
  // planejamento mostra os dois na aba de carregamento; o importador não vê
  const plan = (await call(`/external/queries/railPlanning?tab=load&q=${code}`, { cookie: ck.operador })).body;
  assert.equal(plan.total, 2);
  // a equipe do terminal vê o trem planejado na Ferrovia
  const rail = (await call('/external/queries/railPlanning?tab=load', { cookie: ck.ana })).body;
  assert.ok(rail.total >= 2);
  // cancelar a viagem cancela os agendamentos
  assert.equal((await call(`/external/ops/rail/voyages/${v.body.id}/cancel`, { method: 'POST', cookie: ck.operador })).status, 201);
  assert.equal((await db.query(`SELECT count(*)::int n FROM rail_bookings WHERE train_id = $1 AND cancelled_at IS NULL`, [v.body.id])).rows[0].n, 0);
  assert.equal((await call(`/external/ops/rail/voyages/${v.body.id}/cancel`, { method: 'POST', cookie: ck.operador })).status, 409);
  const closed = await call('/external/ops/rail/bookings', { method: 'POST', cookie: ck.operador, body: { trainId: v.body.id, units: [units[0]] } });
  assert.equal(closed.status, 409);
});

test('TRA: conferentes', { skip }, async () => {
  const cpf = validCpf();
  const bad = await call('/external/ops/inspectors', { method: 'POST', cookie: ck.tra, body: { cpf: '111.111.111-11', name: 'Teste', validUntil: '2099-01-01' } });
  assert.equal(bad.body.fields.cpf, 'validation.cpf');
  const order = await call('/external/ops/inspectors', { method: 'POST', cookie: ck.tra, body: { cpf, name: 'Teste E2E', idIssuedOn: '2026-05-01', validUntil: '2026-04-01' } });
  assert.equal(order.body.fields.validUntil, 'partners.errors.validBeforeIssued');
  const old = await call('/external/ops/inspectors', { method: 'POST', cookie: ck.tra, body: { cpf, name: 'Teste E2E', validUntil: '2020-01-01' } });
  assert.equal(old.body.fields.validUntil, 'partners.errors.expired');
  const soon = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
  const ok = await call('/external/ops/inspectors', { method: 'POST', cookie: ck.tra, body: { cpf, name: 'Teste E2E', rf: 'RF-1', idIssuer: 'SSP/SP', validUntil: soon } });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal((await call('/external/ops/inspectors', { method: 'POST', cookie: ck.tra, body: { cpf, name: 'Outro', validUntil: soon } })).status, 409);
  const mine = (await call('/external/ops/inspectors', { cookie: ck.tra })).body;
  assert.equal(mine.find((i: any) => i.cpf === cpf).validity, 'expiring');
  assert.ok(mine.some((i: any) => i.validity === 'expired') && mine.some((i: any) => i.validity === 'valid'), 'seed');
  assert.ok(mine.every((i: any) => i.company === 'TRA Alemoa'));
  const staff = (await call('/external/ops/inspectors', { cookie: ck.ana })).body;
  assert.ok(staff.some((i: any) => i.cpf === cpf));
  assert.equal((await call(`/external/ops/inspectors/${ok.body.id}/remove`, { method: 'POST', cookie: ck.tra })).status, 201);
  assert.ok(!(await call('/external/ops/inspectors', { cookie: ck.tra })).body.some((i: any) => i.cpf === cpf));
  // removido pode ser cadastrado de novo
  assert.equal((await call('/external/ops/inspectors', { method: 'POST', cookie: ck.tra, body: { cpf, name: 'Teste E2E', validUntil: soon } })).status, 201);
});

test('TRA: CE / DTA com destino ao recinto', { skip }, async () => {
  const mine = (await call('/external/queries/traCe', { cookie: ck.tra })).body;
  assert.ok(mine.total >= 1);
  assert.ok(mine.rows.every((r: any) => r.docType === 'DTA'));
  // outro TRA não vê os documentos da Alemoa
  const tra2 = (await db.query(`SELECT id FROM companies WHERE tenant_id = $1 AND cnpj = '61203595000177'`, [T1])).rows[0].id;
  const n2 = (await db.query(`SELECT count(*)::int n FROM customs_documents WHERE bonded_terminal_company_id = $1`, [tra2])).rows[0].n;
  const staff = (await call('/external/queries/traCe?pageSize=200', { cookie: ck.ana })).body;
  assert.equal(staff.total, mine.total + n2);
  // a equipe muda o TRA de destino no cadastro do documento
  const dta = (await db.query(`SELECT id FROM customs_documents WHERE bonded_terminal_company_id IS NOT NULL AND doc_type = 'DTA' ORDER BY number LIMIT 1`)).rows[0].id;
  const orig = (await db.query(`SELECT bonded_terminal_company_id AS c FROM customs_documents WHERE id = $1`, [dta])).rows[0].c;
  const bad = await call(`/customs-docs/${dta}`, { method: 'PATCH', cookie: ck.ana, body: { bondedTerminalCompanyId: STS01 } });
  assert.equal(bad.status, 400);
  const p = await call(`/customs-docs/${dta}`, { method: 'PATCH', cookie: ck.ana, body: { bondedTerminalCompanyId: tra2 } });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal(p.body.bondedTerminal.name, 'TRA Cubatão');
  assert.equal((await call('/external/queries/traCe', { cookie: ck.tra })).body.total, mine.total - 1);
  await db.query(`UPDATE customs_documents SET bonded_terminal_company_id = $2 WHERE id = $1`, [dta, orig]);
});

test('novas solicitações por perfil', { skip }, async () => {
  const list = async (who: string) => (await call('/requests/options', { cookie: ck[who] })).body.types as string[];
  const arm = await list('armador');
  assert.ok(arm.includes('roll_over'), JSON.stringify(arm));
  const tra = await list('tra');
  assert.ok(tra.includes('complementary_inspection') && tra.includes('scanner_framing'), JSON.stringify(tra));
  assert.ok(!(await list('importador')).includes('roll_over'));
  const r = await call('/requests', {
    method: 'POST',
    cookie: ck.armador,
    body: { facilityId: STS01, type: 'roll_over', data: { rollMode: 'port_change', booking: 'LAZ612013', fromVesselId: '7e000000-0000-0000-0000-000000000002', containers: 'MSCU0070191' } },
  });
  assert.equal(r.status, 400);
  assert.equal(r.body.fields['data.pod'], 'validation.required', JSON.stringify(r.body));
});
