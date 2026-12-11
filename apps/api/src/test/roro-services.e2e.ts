/**
 * Ro-Ro R7 — serviços técnicos:
 *  - EPC/VPC: etapas na sequência (não pula, não começa duas), conclusão da ordem, uma ordem aberta por tipo;
 *  - lavagem fora da norma do destino: espera e avisa o cliente; autorização registrada libera a execução;
 *  - BMSB: só exportação para AU/NZ; na temporada trava o embarque sem tratamento, sem liberação ou vencido; dispensa justificada;
 *  - liberação fitossanitária só pelo perfil do MAPA; inventário de apoio e habilitações.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { vinCheckDigit } from '@docka/shared';
import { call, login } from './helpers';

const skip = !process.env.DATABASE_ADMIN_URL && 'defina DATABASE_ADMIN_URL';
const F = 'f1111111-0000-0000-0000-000000000003';
const VISIT = '7e0e2e00-0000-0000-0000-00000000f607';
let db: Client;
const ck: Record<string, string> = {};
const id: Record<number, string> = {};
const vin = (n: number) => {
  const raw = `LGXS7E000SP${700000 + n}`;
  return raw.slice(0, 8) + vinCheckDigit(raw) + raw.slice(9);
};
const post = (who: string, path: string, body: unknown = {}) => call(path, { method: 'POST', cookie: ck[who], body });
const get = (who: string, path: string) => call(path, { cookie: ck[who] });
let settings: unknown = null;

async function purge() {
  const ids = `SELECT id FROM cargo_vehicles WHERE vin LIKE 'LGXS7E%'`;
  await db.query(`DELETE FROM notifications WHERE template_code = 'roro_wash_auth' AND payload->>'vin' LIKE 'LGXS7E%'`);
  await db.query(`DELETE FROM roro_service_orders WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM roro_tally WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM roro_ramp_ops WHERE vessel_visit_id = $1`, [VISIT]);
  await db.query(`SET app.allow_purge = 'on'`);
  await db.query(`DELETE FROM vehicle_events WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM vehicle_holds WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM cargo_vehicles WHERE vin LIKE 'LGXS7E%'`);
  await db.query(`RESET app.allow_purge`);
  await db.query(`DELETE FROM vessel_visits WHERE id = $1`, [VISIT]);
  await db.query(`DELETE FROM roro_support_assets WHERE code LIKE 'E2E-%'`);
  await db.query(`DELETE FROM roro_certifications WHERE person_name LIKE 'E2E %'`);
}

before(async () => {
  if (skip) return;
  db = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await db.connect();
  await purge();
  settings = (await db.query(`SELECT settings FROM facilities WHERE id = $1`, [F])).rows[0].settings;
  // temporada o ano todo durante o teste
  await db.query(`UPDATE facilities SET settings = jsonb_set(settings, '{roro,bmsb}', '{"seasonStart":"01-01","seasonEnd":"12-31","windowHours":120}') WHERE id = $1`, [F]);
  await db.query(
    `INSERT INTO vessel_visits (id, tenant_id, facility_id, vessel_id, visit_ref, voyage_in, voyage_out, phase, eta, etd)
     VALUES ($1, '11111111-1111-1111-1111-111111111111', $2, 'fe000000-0000-0000-0000-000000000302', 'E2ESVC' || to_char(now(), 'SSMS'), '907N', '907S', 'arrived', now(), now() + interval '2 days')`,
    [VISIT, F],
  );
  ck.sup = await login('roro@docka.dev');
  ck.clerk = await login('conferente@docka.dev');
  ck.vpc = await login('vpc@docka.dev');
  ck.fito = await login('fitossanitario@docka.dev');
  // 1 e 2 para Melbourne, 3 para Zeebrugge, 4 importação; 5 colheitadeira para Auckland
  const def = [
    [1, 'export', 'AUMEL', 'car'],
    [2, 'export', 'AUMEL', 'car'],
    [3, 'export', 'BEZEE', 'car'],
    [4, 'import', 'BRSSZ', 'car'],
    [5, 'export', 'NZAKL', 'high_heavy'],
  ] as const;
  for (const [n, flow, pod, unitType] of def) {
    const r = await post('sup', '/roro/vehicles', { facilityId: F, vin: vin(n), unitType, flow, make: 'Toyota', model: 'Hilux', pod, vesselVisitId: VISIT, lengthM: unitType === 'car' ? 5.3 : 10 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    id[n] = r.body.id;
  }
  await db.query(
    `UPDATE cargo_vehicles SET status = 'in_yard', arrived_at = now(), shipper_company_id = (SELECT shipper_company_id FROM cargo_vehicles WHERE id = md5('ro-veh-exp-1')::uuid)
      WHERE vin LIKE 'LGXS7E%'`,
  );
});
after(async () => {
  if (skip) return;
  await db.query(`UPDATE facilities SET settings = $2 WHERE id = $1`, [F, settings]);
  await purge();
  await db.end();
});

test('EPC/VPC: etapas na sequência, uma ordem aberta por tipo', { skip }, async () => {
  const bad = await post('sup', '/roro/services', { facilityId: F, vehicleId: id[3], kind: 'epc', services: [] });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.fields.services, 'roro.services.errors.noServices');
  const r = await post('sup', '/roro/services', { facilityId: F, vehicleId: id[3], kind: 'epc', services: ['preservation', 'ev_charge'], clientRef: 'PO-1' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const o = r.body;
  assert.match(o.number, /^OS\d{2}-\d{6}$/);
  assert.deepEqual(o.steps.map((s: any) => s.service), ['preservation', 'ev_charge']);
  assert.ok(o.client, 'cliente vem do veículo');
  assert.equal((await post('sup', '/roro/services', { facilityId: F, vehicleId: id[3], kind: 'epc', services: ['fueling'] })).body.code, 'roro.services.errors.openExists');
  // o conferente executa; o fiscal não
  assert.equal((await post('fito', `/roro/services/${o.id}/start`)).status, 403);
  assert.equal((await post('clerk', `/roro/services/${o.id}/finish`)).body.code, 'roro.services.errors.noRunning');
  let x = (await post('vpc', `/roro/services/${o.id}/start`, { notes: 'Faixa técnica 2' })).body;
  assert.equal(x.status, 'in_progress');
  assert.equal(x.steps[0].status, 'in_progress');
  assert.equal(x.can.start, false);
  assert.equal((await post('vpc', `/roro/services/${o.id}/start`)).body.code, 'roro.services.errors.stepRunning');
  x = (await post('vpc', `/roro/services/${o.id}/finish`)).body;
  assert.equal(x.steps[0].status, 'done');
  assert.equal(x.current, 'ev_charge');
  await post('clerk', `/roro/services/${o.id}/start`);
  x = (await post('clerk', `/roro/services/${o.id}/finish`, { notes: 'Bateria em 80%' })).body;
  assert.equal(x.status, 'done');
  assert.ok(x.doneAt);
  assert.equal((await post('sup', `/roro/services/${o.id}/cancel`, { reason: 'Teste' })).body.code, 'roro.services.errors.closed');
  const ev = (await get('sup', `/roro/vehicles/${id[3]}`)).body.events.filter((e: any) => e.type === 'service').map((e: any) => e.data.action);
  assert.deepEqual(ev.sort(), ['done', 'opened', 'started', 'started', 'stepDone'].sort());
  const mine = (await get('sup', `/roro/services/vehicle/${id[3]}`)).body;
  assert.equal(mine.orders.length, 1);
  assert.equal(mine.bmsb, null, 'Zeebrugge não pede BMSB');
});

test('lavagem fora da norma: avisa o cliente e espera a autorização', { skip }, async () => {
  const company = (await db.query(`SELECT shipper_company_id FROM cargo_vehicles WHERE id = $1`, [id[2]])).rows[0].shipper_company_id;
  const r = await post('sup', '/roro/services', { facilityId: F, vehicleId: id[2], kind: 'wash', washType: 'car_wash', destCompliance: 'non_compliant', notes: 'Barro no assoalho' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const o = r.body;
  assert.equal(o.status, 'awaiting_auth');
  const users = (await db.query(`SELECT count(*)::int n FROM users WHERE company_id = $1 AND status = 'active' AND deleted_at IS NULL`, [company])).rows[0].n;
  assert.equal(o.notified, users);
  if (users) {
    const n = (await db.query(`SELECT payload FROM notifications WHERE template_code = 'roro_wash_auth' AND payload->>'orderId' = $1 LIMIT 1`, [o.id])).rows[0].payload;
    assert.equal(n.vin, vin(2));
    assert.match(n.destino, /AUMEL/);
  }
  assert.equal((await post('vpc', `/roro/services/${o.id}/start`)).body.code, 'roro.services.errors.awaitingAuth');
  const noName = await post('sup', `/roro/services/${o.id}/authorize`, { approved: true, byName: '', channel: 'email' });
  assert.equal(noName.status, 400);
  const a = (await post('sup', `/roro/services/${o.id}/authorize`, { approved: true, byName: 'Carla Menezes', channel: 'phone' })).body;
  assert.equal(a.status, 'pending');
  assert.equal(a.authByName, 'Carla Menezes');
  assert.equal((await post('vpc', `/roro/services/${o.id}/start`)).body.status, 'in_progress');
  // recusa encerra
  const r2 = (await post('sup', '/roro/services', { facilityId: F, vehicleId: id[1], kind: 'wash', washType: 'car_wash', destCompliance: 'non_compliant' })).body;
  const refused = (await post('sup', `/roro/services/${r2.id}/authorize`, { approved: false, byName: 'Carla Menezes', channel: 'email', notes: 'Lava no destino' })).body;
  assert.equal(refused.status, 'refused');
  assert.equal(refused.can.start, false);
});

test('BMSB: trava o embarque até tratar, liberar e dentro do prazo; dispensa justificada', { skip }, async () => {
  assert.equal((await post('sup', '/roro/services', { facilityId: F, vehicleId: id[3], kind: 'bmsb' })).body.fields?.vehicleId, 'roro.services.errors.notBmsbDest');
  assert.equal((await post('sup', '/roro/services', { facilityId: F, vehicleId: id[4], kind: 'bmsb' })).body.fields?.vehicleId, 'roro.services.errors.notExport');
  let board = (await get('sup', `/roro/services/bmsb?facilityId=${F}`)).body;
  assert.equal(board.season, true);
  const st = () => Object.fromEntries(board.rows.filter((r: any) => r.vin.startsWith('LGXS7E') || r.vehicleId === id[5]).map((r: any) => [r.vehicleId, r.state]));
  assert.equal(st()[id[1]], 'none');
  assert.equal(st()[id[5]], 'none');

  // embarque na rampa: o 1 não embarca sem BMSB
  const op = await post('sup', '/roro/ramp/ops', { vesselVisitId: VISIT, operation: 'load', rampMode: 'stern' });
  assert.equal(op.status, 201, JSON.stringify(op.body));
  const tally = (n: number) => post('clerk', `/roro/ramp/ops/${op.body.id}/tally`, { read: vin(n), mode: 'vin' });
  let t1 = (await tally(1)).body;
  assert.equal(t1.outcome, 'blocked', JSON.stringify(t1));
  assert.equal(t1.code, 'roro.ramp.tally.bmsb.missing');

  // ordens em lote: o 1 e a colheitadeira (fumigação)
  const bulk = (await post('sup', '/roro/services/bmsb/orders', { facilityId: F, vehicleIds: [id[1], id[5], id[3]] })).body;
  assert.equal(bulk.created, 2);
  assert.equal(bulk.skipped.length, 1);
  const list = (await get('sup', `/roro/services?facilityId=${F}&kind=bmsb&q=${vin(5).slice(-6)}`)).body;
  assert.equal(list[0].bmsbMethod, 'fumigation');
  assert.equal(list[0].regulation, 'mpi_nz');
  const o1 = (await get('sup', `/roro/services?facilityId=${F}&kind=bmsb&q=${vin(1).slice(-6)}`)).body[0];
  await post('vpc', `/roro/services/${o1.id}/start`);
  t1 = (await tally(1)).body;
  assert.equal(t1.code, 'roro.ramp.tally.bmsb.missing', 'em tratamento ainda não embarca');
  const done = (await post('vpc', `/roro/services/${o1.id}/finish`)).body;
  assert.equal(done.status, 'done');
  assert.ok(Math.abs(Date.parse(done.validUntil) - Date.parse(done.treatedAt) - 120 * 3600000) < 5000, 'prazo de 120 h');
  assert.equal((await tally(1)).body.code, 'roro.ramp.tally.bmsb.notReleased');
  // liberação: só o fiscal
  assert.equal((await post('sup', `/roro/services/${o1.id}/release`, { certificateNo: 'MAPA-1' })).status, 403);
  const rel = (await post('fito', `/roro/services/${o1.id}/release`, { certificateNo: 'mapa-ph-26-0999' })).body;
  assert.ok(rel.phytoReleasedAt, JSON.stringify(rel));
  assert.equal(rel.certificateNo, 'MAPA-PH-26-0999');
  board = (await get('sup', `/roro/services/bmsb?facilityId=${F}`)).body;
  assert.equal(st()[id[1]], 'valid');
  // vencido não embarca
  await db.query(`UPDATE roro_service_orders SET valid_until = now() - interval '1 hour' WHERE id = $1`, [o1.id]);
  assert.equal((await tally(1)).body.code, 'roro.ramp.tally.bmsb.expired');
  board = (await get('sup', `/roro/services/bmsb?facilityId=${F}`)).body;
  assert.equal(st()[id[1]], 'expired');
  await db.query(`UPDATE roro_service_orders SET valid_until = now() + interval '100 hours' WHERE id = $1`, [o1.id]);
  t1 = (await tally(1)).body;
  assert.equal(t1.outcome, 'ok', JSON.stringify(t1));

  // dispensa: o 2 embarca sem tratamento, com justificativa
  assert.equal((await tally(2)).body.code, 'roro.ramp.tally.bmsb.missing');
  assert.equal((await post('clerk', '/roro/services/bmsb/waive', { facilityId: F, vehicleId: id[2], reason: 'Veículo zero, lacrado de fábrica' })).status, 403);
  const w = (await post('sup', '/roro/services/bmsb/waive', { facilityId: F, vehicleId: id[2], reason: 'Veículo zero, lacrado de fábrica' })).body;
  assert.equal(w.status, 'waived');
  assert.equal((await tally(2)).body.outcome, 'ok');
  const k = (await get('sup', `/roro/services/kpis?facilityId=${F}`)).body;
  assert.ok(k.open >= 1 && k.bmsbAtRisk >= 1, JSON.stringify(k));

  // fora da temporada não trava
  await db.query(`UPDATE facilities SET settings = jsonb_set(settings, '{roro,bmsb}', '{"seasonStart":"02-30","seasonEnd":"02-30"}') WHERE id = $1`, [F]);
  assert.equal((await get('sup', `/roro/services/bmsb?facilityId=${F}`)).body.season, false);
});

test('inventário de apoio e habilitações', { skip }, async () => {
  const a = await post('sup', '/roro/support/assets', { facilityId: F, kind: 'consumable', code: 'e2e-film', name: 'Fluid film teste', unit: 'L', qty: 10, minQty: 4 });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal((await post('sup', '/roro/support/assets', { facilityId: F, kind: 'tool', code: 'E2E-FILM', name: 'Outro' })).body.fields?.code, 'roro.support.errors.codeTaken');
  assert.equal((await post('vpc', `/roro/support/assets/${a.body.id}/moves`, { kind: 'out', qty: 2 })).status, 403, 'estoque só com quem cuida do inventário');
  assert.equal((await post('sup', `/roro/support/assets/${a.body.id}/moves`, { kind: 'out', qty: 11 })).body.code, 'roro.support.errors.noStock');
  assert.equal((await post('sup', `/roro/support/assets/${a.body.id}/moves`, { kind: 'out', qty: 7, reason: 'OS teste' })).status, 201);
  const b = await post('sup', '/roro/support/assets', { facilityId: F, kind: 'jump_start', code: 'E2E-BOOST', name: 'Booster teste' });
  assert.equal((await post('vpc', `/roro/support/assets/${b.body.id}/moves`, { kind: 'checkout' })).status, 400, 'retirada pede com quem fica');
  assert.equal((await post('vpc', `/roro/support/assets/${b.body.id}/moves`, { kind: 'checkout', party: 'Diego' })).status, 201);
  assert.equal((await post('clerk', `/roro/support/assets/${b.body.id}/moves`, { kind: 'checkout', party: 'Outro' })).body.code, 'roro.support.errors.inUse');
  let list = (await get('vpc', `/roro/support/assets?facilityId=${F}`)).body;
  const film = list.find((x: any) => x.code === 'E2E-FILM');
  assert.equal(film.qty, 3);
  assert.equal(film.low, true);
  assert.equal(list.find((x: any) => x.code === 'E2E-BOOST').holder, 'Diego');
  assert.equal((await post('vpc', `/roro/support/assets/${b.body.id}/moves`, { kind: 'return' })).status, 201);
  list = (await get('vpc', `/roro/support/assets?facilityId=${F}`)).body;
  assert.equal(list.find((x: any) => x.code === 'E2E-BOOST').status, 'available');

  const day = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
  assert.equal((await post('sup', '/roro/support/certifications', { facilityId: F, personName: 'E2E Ana', competence: 'ramp_driver', issuedOn: day(10), validUntil: day(5) })).body.fields?.validUntil, 'roro.support.errors.validBeforeIssue');
  const c = await post('sup', '/roro/support/certifications', { facilityId: F, personName: 'E2E Ana', competence: 'ramp_driver', validUntil: day(-3) });
  assert.equal(c.status, 201);
  await post('sup', '/roro/support/certifications', { facilityId: F, personName: 'E2E Bia', competence: 'ev_handling', validUntil: day(10) });
  let cs = (await get('clerk', `/roro/support/certifications?facilityId=${F}`)).body;
  assert.equal(cs.find((x: any) => x.personName === 'E2E Ana').state, 'expired');
  assert.equal(cs.find((x: any) => x.personName === 'E2E Bia').state, 'expiring');
  assert.equal((await call(`/roro/support/certifications/${c.body.id}`, { method: 'PATCH', cookie: ck.clerk, body: { validUntil: day(300) } })).status, 403);
  assert.equal((await call(`/roro/support/certifications/${c.body.id}`, { method: 'PATCH', cookie: ck.sup, body: { validUntil: day(300) } })).status, 200);
  cs = (await get('clerk', `/roro/support/certifications?facilityId=${F}`)).body;
  const ana = cs.find((x: any) => x.personName === 'E2E Ana');
  assert.equal(ana.state, 'valid');
  assert.equal(ana.competence, 'ramp_driver', 'PATCH mexe só no que veio');
});
