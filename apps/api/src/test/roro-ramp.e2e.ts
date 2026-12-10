/**
 * Ro-Ro R2 — navio e rampa:
 *  - conferente conta, mas não abre operação nem revisa exceção; modelo do navio só com roro.ramp.supervise;
 *  - descarga só verifica o manifesto: porto errado, fora do manifesto, unidade extra (aceita cria o aviso);
 *  - leitura por VIN, cauda (ambígua → escolha) e PIN do manifesto; a mesma unidade conta uma vez, mesmo em leituras simultâneas;
 *  - embarque: bloqueio impede, fora do pátio impede; posição no convés respeita interditada, altura, CEU, comprimento e peso;
 *  - fechamento exige exceções revisadas; MAFI níveis 1–4; peação; PDFs e CSV.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { vinCheckDigit } from '@docka/shared';
import { API, call, login, T1 } from './helpers';

const skip = !process.env.DATABASE_ADMIN_URL && 'defina DATABASE_ADMIN_URL';
const F = 'f1111111-0000-0000-0000-000000000003';
const VESSEL = 'fe000000-0000-0000-0000-0000000003e2';
const VISIT = '7e0e2e00-0000-0000-0000-00000000f602';
let db: Client;
const ck: Record<string, string> = {};
const vin = (n: number) => {
  const raw = `9BWR2E000SP${800000 + n}`;
  return raw.slice(0, 8) + vinCheckDigit(raw) + raw.slice(9);
};
const id: Record<string, string> = {};
const lane: Record<string, string> = {};
let dis = '';
let load = '';

const post = (who: string, path: string, body: unknown) => call(path, { method: 'POST', cookie: ck[who], body });
async function upload(path: string, name: string, data: Buffer | string, fields: Record<string, string>, who = 'sup') {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  form.append('file', new Blob([typeof data === 'string' ? Buffer.from(data, 'utf8') : data]), name);
  const r = await fetch(API + path, { method: 'POST', headers: { Cookie: ck[who], 'Accept-Language': 'pt-BR' }, body: form });
  return { status: r.status, body: await r.json() };
}
async function raw(path: string, who = 'sup') {
  const r = await fetch(API + path, { headers: { Cookie: ck[who], 'Accept-Language': 'pt-BR' } });
  return { status: r.status, type: r.headers.get('content-type') ?? '', buf: Buffer.from(await r.arrayBuffer()) };
}
const vidOf = async (v: string) => (await db.query(`SELECT id FROM cargo_vehicles WHERE vin = $1 AND status <> 'cancelled'`, [v])).rows[0]?.id as string;

async function purge() {
  await db.query(`DELETE FROM roro_stowage WHERE vessel_visit_id = $1`, [VISIT]);
  await db.query(`DELETE FROM roro_tally WHERE op_id IN (SELECT id FROM roro_ramp_ops WHERE vessel_visit_id = $1)`, [VISIT]);
  await db.query(`DELETE FROM roro_tally_exceptions WHERE op_id IN (SELECT id FROM roro_ramp_ops WHERE vessel_visit_id = $1)`, [VISIT]);
  await db.query(`DELETE FROM roro_ramp_ops WHERE vessel_visit_id = $1`, [VISIT]);
  await db.query(`SET app.allow_purge = 'on'`);
  const ids = `SELECT id FROM cargo_vehicles WHERE vin LIKE '9BWR2E%' OR vin LIKE 'E2ER-%' OR vessel_visit_id = '${VISIT}'`;
  await db.query(`UPDATE cargo_vehicles SET mafi_parent_id = NULL, mafi_level = NULL WHERE mafi_parent_id IN (${ids})`);
  await db.query(`DELETE FROM vehicle_events WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM vehicle_holds WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM cargo_vehicles WHERE id IN (${ids})`);
  await db.query(`RESET app.allow_purge`);
  await db.query(`DELETE FROM roro_manifest_imports WHERE manifest_id IN (SELECT id FROM roro_manifests WHERE vessel_visit_id = $1)`, [VISIT]);
  await db.query(`DELETE FROM roro_manifests WHERE vessel_visit_id = $1`, [VISIT]);
  await db.query(`DELETE FROM vessel_visits WHERE id = $1`, [VISIT]);
  await db.query(`DELETE FROM roro_vessel_lanes WHERE deck_id IN (SELECT id FROM roro_vessel_decks WHERE vessel_id = $1)`, [VESSEL]);
  await db.query(`DELETE FROM roro_vessel_decks WHERE vessel_id = $1`, [VESSEL]);
  await db.query(`DELETE FROM vessels WHERE id = $1`, [VESSEL]);
}

before(async () => {
  if (skip) return;
  db = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await db.connect();
  await purge();
  await db.query(`INSERT INTO vessels (id, tenant_id, name, imo_number, vessel_type, flag, loa_m) VALUES ($1, $2, 'E2E RAMPA', '9000032', 'pctc', 'BR', 180)`, [VESSEL, T1]);
  await db.query(
    `INSERT INTO vessel_visits (id, tenant_id, facility_id, vessel_id, visit_ref, voyage_in, voyage_out, phase, eta, etd)
     VALUES ($1, $2, $3, $4, 'E2ERMP' || to_char(now(), 'SSMS'), '902N', '902S', 'created', now() + interval '1 day', now() + interval '2 days')`,
    [VISIT, T1, F, VESSEL],
  );
  ck.sup = await login('roro@docka.dev');
  ck.clerk = await login('conferente@docka.dev');
});
after(async () => {
  if (skip) return;
  await purge();
  await db.end();
});

test('modelo do navio: decks e faixas só com supervisão; conferente fica de fora', { skip }, async () => {
  assert.equal((await post('clerk', `/roro/vessels/${VESSEL}/decks`, { deckNo: 1 })).status, 403);
  assert.equal((await post('clerk', '/roro/ramp/ops', { vesselVisitId: VISIT, operation: 'load' })).status, 403);
  const d1 = await post('sup', `/roro/vessels/${VESSEL}/decks`, { deckNo: 1, name: 'Convés baixo', heightM: '2', maxHeightM: '1,8' });
  assert.equal(d1.status, 201, JSON.stringify(d1.body));
  const d2 = await post('sup', `/roro/vessels/${VESSEL}/decks`, { deckNo: 2, heightM: 5, maxHeightM: 4.5 });
  const decks = d2.body;
  assert.deepEqual(decks.map((d: any) => [d.deckNo, d.maxHeightM]), [[1, 1.8], [2, 4.5]]);
  assert.equal((await post('sup', '/roro/vessel-lanes/bulk', { deckId: decks[0].id, hold: 'h1', count: 2, lengthM: 10, ceuCapacity: 3 })).status, 201);
  assert.equal((await post('sup', '/roro/vessel-lanes/bulk', { deckId: decks[1].id, hold: 'H1', count: 1, lengthM: 60, ceuCapacity: 12, maxWeightT: 3 })).status, 201);
  const bad = await post('sup', '/roro/vessel-lanes/bulk', { deckId: decks[1].id, hold: 'H 1', count: 0 });
  assert.equal(bad.body.fields.hold, 'roro.ramp.errors.hold');
  assert.equal(bad.body.fields.count, 'validation.range');
  const all = (await call(`/roro/vessels/${VESSEL}/decks`, { cookie: ck.clerk })).body;
  for (const d of all) for (const l of d.lanes) lane[l.code] = l.id;
  assert.deepEqual(Object.keys(lane).sort(), ['1-H1-01', '1-H1-02', '2-H1-01']);
  const ng = await call(`/roro/vessel-lanes/${lane['1-H1-02']}`, { method: 'PATCH', cookie: ck.sup, body: { noGo: true } });
  assert.equal(ng.status, 200);
  const after = (await call(`/roro/vessels/${VESSEL}/decks`, { cookie: ck.sup })).body[0].lanes;
  assert.deepEqual(after.map((l: any) => [l.code, l.noGo, l.lengthM]), [['1-H1-01', false, 10], ['1-H1-02', true, 10]], 'PATCH só muda o que veio');
});

test('manifestos da escala: PIN de leitura no embarque, POD na descarga', { skip }, async () => {
  const exp = await post('sup', '/roro/manifests', { facilityId: F, vesselVisitId: VISIT, direction: 'export' });
  assert.equal(exp.status, 201, JSON.stringify(exp.body));
  const rowsE = [['VIN', 'MARCA', 'MODELO', 'TIPO', 'POD', 'PIN']];
  for (let n = 1; n <= 8; n++) rowsE.push([vin(n), 'Volkswagen', 'Polo', 'AUTO', 'DEBRV', `77${String(n).padStart(5, '0')}`]);
  const e = await upload(`/roro/manifests/${exp.body.id}/import`, 'exp.csv', rowsE.map((r) => r.join(';')).join('\r\n'), { dryRun: '0' });
  assert.equal(e.status, 201, JSON.stringify(e.body));
  assert.equal(e.body.created, 8);
  const imp = await post('sup', '/roro/manifests', { facilityId: F, vesselVisitId: VISIT, direction: 'import' });
  const rowsI = [['VIN', 'MARCA', 'TIPO', 'POD']];
  for (const n of [51, 52, 55, 1051]) rowsI.push([vin(n), 'BYD', 'AUTO', n === 52 ? 'DEBRV' : 'BRSSZ']);
  const i = await upload(`/roro/manifests/${imp.body.id}/import`, 'imp.csv', rowsI.map((r) => r.join(';')).join('\r\n'), { dryRun: '0' });
  assert.equal(i.body.created, 4, JSON.stringify(i.body));
  id.impManifest = imp.body.id;
  const codes = (await db.query(`SELECT scan_codes FROM cargo_vehicles WHERE vin = $1`, [vin(1)])).rows[0].scan_codes;
  assert.deepEqual(codes, ['7700001']);
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 51, 52, 55, 1051]) id[n] = await vidOf(vin(n));
});

test('descarga verifica o manifesto: VIN, cauda ambígua, porto errado, fora do manifesto, extra e leituras simultâneas', { skip }, async () => {
  const op = await post('sup', '/roro/ramp/ops', { vesselVisitId: VISIT, operation: 'discharge', rampMode: 'stern', gangs: [{ code: 'a', drivers: ['João'] }] });
  assert.equal(op.status, 201, JSON.stringify(op.body));
  dis = op.body.id;
  assert.equal((await post('sup', '/roro/ramp/ops', { vesselVisitId: VISIT, operation: 'discharge' })).body.code, 'roro.ramp.errors.opOpen');
  const t = (body: object) => post('clerk', `/roro/ramp/ops/${dis}/tally`, { gang: 'A', ...body });

  assert.equal((await t({ read: vin(51), gang: 'Z' })).body.fields.gang, 'roro.ramp.errors.gangUnknown');
  const ok = await t({ read: `  ${vin(51).toLowerCase()} `, mode: 'vin' });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.deepEqual([ok.body.outcome, ok.body.vehicle.vin, ok.body.done, ok.body.remaining], ['ok', vin(51), 1, 3]);
  assert.equal((await t({ read: vin(51) })).body.outcome, 'duplicate');

  const amb = await t({ read: '051', mode: 'tail' });
  assert.equal(amb.body.outcome, 'ambiguous');
  assert.deepEqual(amb.body.candidates.map((c: any) => c.vin).sort(), [vin(51), vin(1051)].sort());
  const pick = await t({ read: '051', mode: 'tail', vehicleId: id[1051] });
  assert.deepEqual([pick.body.outcome, pick.body.vehicle.vin], ['ok', vin(1051)]);

  const wp = await t({ read: vin(52) });
  assert.deepEqual([wp.body.outcome, wp.body.exception.kind], ['exception', 'wrong_port']);
  const seedVin = (await db.query(`SELECT vin FROM cargo_vehicles WHERE facility_id = $1 AND vessel_visit_id <> $2 AND scan_codes <> '{}' LIMIT 1`, [F, VISIT])).rows[0].vin;
  const nom = await t({ read: seedVin });
  assert.equal(nom.body.exception.kind, 'not_on_manifest');
  const extra = await t({ read: vin(99) });
  assert.equal(extra.body.exception.kind, 'extra_unit');
  assert.equal((await t({ read: vin(99) })).body.exception.id, extra.body.exception.id, 'a mesma leitura não abre outra exceção');

  // duas leituras ao mesmo tempo: conta uma vez
  const both = await Promise.all([t({ read: vin(55) }), t({ read: vin(55) })]);
  assert.equal(both.filter((r) => r.body.outcome === 'ok').length, 1, JSON.stringify(both.map((r) => r.body)));
  assert.equal((await db.query(`SELECT count(*)::int n FROM roro_tally WHERE op_id = $1 AND vehicle_id = $2`, [dis, id[55]])).rows[0].n, 1);

  const board = (await call(`/roro/ramp/ops/${dis}/board`, { cookie: ck.clerk })).body;
  assert.equal(board.done, 3);
  const pub = await call(`/roro/ramp/ops/${dis}/public`, { cookie: ck.clerk });
  assert.equal(pub.status, 200);
  assert.ok(!JSON.stringify(pub.body).includes(vin(51)), 'painel da TV sem VIN');

  // fechamento só com as exceções revisadas
  const pending = await post('sup', `/roro/ramp/ops/${dis}/close`, {});
  assert.equal(pending.status, 409);
  assert.equal(pending.body.code, 'roro.ramp.errors.pendingExceptions');
  assert.equal((await post('clerk', `/roro/ramp/exceptions/${extra.body.exception.id}/review`, { decision: 'accept' })).status, 403);
  const acc = await post('sup', `/roro/ramp/exceptions/${extra.body.exception.id}/review`, { decision: 'accept', unitType: 'van', make: 'BYD', notes: 'Fora do manifesto, confirmado com o armador' });
  assert.equal(acc.status, 201, JSON.stringify(acc.body));
  const nv = (await db.query(`SELECT status, flow, unit_type, manifest_id FROM cargo_vehicles WHERE vin = $1`, [vin(99)])).rows[0];
  assert.deepEqual([nv.status, nv.flow, nv.unit_type, nv.manifest_id], ['discharged', 'import', 'van', id.impManifest]);
  assert.equal((await post('sup', `/roro/ramp/exceptions/${extra.body.exception.id}/review`, { decision: 'reject' })).body.code, 'roro.ramp.errors.reviewed');
  await post('sup', `/roro/ramp/exceptions/${wp.body.exception.id}/review`, { decision: 'reject', notes: 'Fica a bordo' });
  await post('sup', `/roro/ramp/exceptions/${nom.body.exception.id}/review`, { decision: 'reject' });
  assert.equal((await db.query(`SELECT status FROM cargo_vehicles WHERE vin = $1`, [vin(52)])).rows[0].status, 'expected');

  const pdf = await raw(`/roro/ramp/ops/${dis}/key-receipt.pdf`);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.buf.subarray(0, 5).toString(), '%PDF-');
  const closed = await post('sup', `/roro/ramp/ops/${dis}/close`, {});
  assert.equal(closed.status, 201, JSON.stringify(closed.body));
  assert.equal(closed.body.status, 'closed');
  assert.equal((await t({ read: vin(52) })).body.code, 'roro.ramp.errors.opClosed');
  const ev = (await db.query(`SELECT event_type FROM vehicle_events WHERE vehicle_id = $1 ORDER BY occurred_at`, [id[51]])).rows.map((r) => r.event_type);
  assert.ok(ev.includes('discharged'));
});

test('embarque: PIN, bloqueio, fora do pátio e posição no convés com limites', { skip }, async () => {
  await db.query(`UPDATE cargo_vehicles SET status = 'in_yard' WHERE id = ANY ($1)`, [[1, 2, 4, 5, 6, 7, 8].map((n) => id[n])]);
  await db.query(`UPDATE cargo_vehicles SET height_m = 2.0, weight_t = 2 WHERE id = ANY ($1)`, [[id[6], id[7]]]);
  load = (await post('sup', '/roro/ramp/ops', { vesselVisitId: VISIT, operation: 'load', gangs: [{ code: 'A' }, { code: 'B' }] })).body.id;
  const t = (body: object) => post('clerk', `/roro/ramp/ops/${load}/tally`, { gang: 'B', ...body });

  const pin = await t({ read: '77 00001', mode: 'scan', laneId: lane['1-H1-01'], facing: 'aft' });
  assert.equal(pin.status, 201, JSON.stringify(pin.body));
  assert.deepEqual([pin.body.outcome, pin.body.vehicle.vin, pin.body.stowed], ['ok', vin(1), '1-H1-01'], JSON.stringify(pin.body));
  assert.equal((await t({ read: '7700001' })).body.outcome, 'duplicate');

  await post('sup', `/roro/vehicles/${id[2]}/holds`, { holdType: 'line', reason: 'Frete a pagar' });
  const held = await t({ read: vin(2) });
  assert.deepEqual([held.body.outcome, held.body.holds], ['blocked', ['line']]);
  const out = await t({ read: vin(3) });
  assert.deepEqual([out.body.outcome, out.body.code], ['blocked', 'roro.ramp.tally.notInYard']);

  // no-go recusa na própria leitura e nada é contado
  const ng = await t({ read: vin(4), laneId: lane['1-H1-02'] });
  assert.equal(ng.body.fields.laneId, 'roro.ramp.errors.noGo');
  assert.equal((await db.query(`SELECT status FROM cargo_vehicles WHERE id = $1`, [id[4]])).rows[0].status, 'in_yard');
  // R3: ocorrência aberta não impede o embarque, mas aparece na leitura e no painel
  await post('clerk', `/roro/vehicles/${id[4]}/troubles`, { kind: 'wont_start', notes: 'Empurrado até a rampa' });
  for (const n of [4, 5, 6, 7]) {
    const r = await t({ read: vin(n), damaged: n === 7, damageNote: n === 7 ? 'Risco na porta' : null });
    assert.equal(r.body.outcome, 'ok');
    if (n === 4) assert.deepEqual(r.body.troubles, ['wont_start']);
    else assert.equal(r.body.troubles, undefined);
  }
  const lb = (await call(`/roro/ramp/ops/${load}/board`, { cookie: ck.clerk })).body;
  assert.deepEqual(lb.troubles.map((x: any) => [x.vin, x.kind]), [[vin(4), 'wont_start']]);

  const stow = (n: number, body: object) => post('clerk', `/roro/ramp/visits/${VISIT}/stow`, { vehicleId: id[n], ...body });
  const s4 = await stow(4, { laneId: lane['1-H1-01'] });
  assert.equal(s4.status, 201, JSON.stringify(s4.body));
  const full = await stow(5, { laneId: lane['1-H1-01'] });
  assert.equal(full.body.fields.laneId, 'roro.ramp.errors.laneFull');
  assert.match(full.body.message, /1-H1-01/);
  const high = await stow(6, { laneId: lane['1-H1-01'] });
  assert.equal(high.body.fields.laneId, 'roro.ramp.errors.tooHigh');
  assert.equal((await stow(6, { laneId: lane['2-H1-01'] })).status, 201);
  assert.equal((await stow(7, { laneId: lane['2-H1-01'] })).body.fields.laneId, 'roro.ramp.errors.laneWeight');
  assert.equal((await stow(5, {})).body.fields.laneId, 'roro.ramp.errors.stowWhere');
  const txt = await stow(5, { deck: '3', hold: 'H2' });
  assert.equal(txt.status, 201);
  const notTallied = await stow(8, { deck: '3' });
  assert.equal(notTallied.body.fields.vehicleId, 'roro.ramp.errors.notTallied');

  const plan = (await call(`/roro/ramp/visits/${VISIT}/deck-plan`, { cookie: ck.clerk })).body;
  assert.deepEqual(plan.decks[0].lanes[0].vehicles.map((v: any) => [v.vin, v.facing]), [[vin(1), 'aft'], [vin(4), 'fwd']]);
  assert.equal(plan.decks[0].holds[0].full, true);
  assert.deepEqual(plan.textual.map((x: any) => [x.vin, x.deck, x.hold]), [[vin(5), '3', 'H2']]);
  assert.deepEqual(plan.unstowed.map((x: any) => x.vin), [vin(7)]);
  assert.deepEqual([plan.totals.units, plan.totals.weightT, plan.totals.cgHeightM], [4, 2, 5]);
  assert.equal((await db.query(`SELECT count(*)::int n FROM vehicle_holds WHERE vehicle_id = $1 AND hold_type = 'damage' AND released_at IS NULL`, [id[7]])).rows[0].n, 1);

  // faixa ocupada não vira interditada nem some
  assert.equal((await call(`/roro/vessel-lanes/${lane['1-H1-01']}`, { method: 'PATCH', cookie: ck.sup, body: { noGo: true } })).body.fields.noGo, 'roro.ramp.errors.laneInUse');
  assert.equal((await call(`/roro/vessel-decks/${plan.decks[0].id}`, { method: 'DELETE', cookie: ck.sup })).status, 409);

  const pdf = await raw(`/roro/ramp/visits/${VISIT}/stowage.pdf`);
  assert.equal(pdf.buf.subarray(0, 5).toString(), '%PDF-');
  const csv = await raw(`/roro/ramp/visits/${VISIT}/stowage.csv`);
  assert.match(csv.type, /text\/csv/);
  assert.ok(csv.buf.toString().includes(vin(1)) && csv.buf.toString().includes('1-H1-01'));
  assert.equal((await raw(`/roro/ramp/ops/${load}/report.pdf`)).buf.subarray(0, 5).toString(), '%PDF-');
  assert.deepEqual(
    (await call(`/roro/ramp/ops/${load}/tallies`, { cookie: ck.sup })).body.map((x: any) => x.gang).filter((g: string) => g === 'B').length,
    5,
  );
});

test('MAFI: níveis 1–4, nível ocupado, peação só para carga de projeto', { skip }, async () => {
  const m = await post('sup', '/roro/vehicles', { facilityId: F, vin: 'E2ER-MAFI-1', tempId: true, unitType: 'mafi', flow: 'export', vesselVisitId: VISIT });
  assert.equal(m.status, 201, JSON.stringify(m.body));
  const s1 = await post('clerk', `/roro/vehicles/${id[8]}/mafi`, { parentId: m.body.id, level: 1 });
  assert.equal(s1.status, 201, JSON.stringify(s1.body));
  assert.deepEqual([s1.body.trailer.vin, s1.body.level], ['E2ER-MAFI-1', 1]);
  const taken = await post('clerk', `/roro/vehicles/${id[3]}/mafi`, { parentId: m.body.id, level: 1 });
  assert.equal(taken.body.fields.level, 'roro.ramp.errors.mafiLevelTaken');
  assert.equal((await post('clerk', `/roro/vehicles/${id[3]}/mafi`, { parentId: m.body.id, level: 5 })).body.fields.level, 'roro.ramp.errors.mafiLevel');
  assert.equal((await post('clerk', `/roro/vehicles/${id[3]}/mafi`, { parentId: id[8], level: 2 })).body.fields.parentId, 'roro.ramp.errors.notMafi');
  assert.equal((await post('clerk', `/roro/vehicles/${id[3]}/mafi`, { parentId: m.body.id, level: 2 })).status, 201);
  const stack = (await call(`/roro/vehicles/${m.body.id}/mafi`, { cookie: ck.clerk })).body.stack;
  assert.deepEqual(stack.map((x: any) => [x.vin, x.level]), [[vin(8), 1], [vin(3), 2]]);
  const off = await call(`/roro/vehicles/${id[3]}/mafi`, { method: 'DELETE', cookie: ck.clerk });
  assert.equal(off.body.trailer, null);

  const car = await upload(`/roro/vehicles/${id[8]}/lashing`, 'x.txt', '', { notes: 'x' }, 'clerk');
  assert.equal(car.body.fields.notes, 'roro.ramp.errors.lashingType');
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
  const l = await upload(`/roro/vehicles/${m.body.id}/lashing`, 'peacao.png', png, { notes: '4 cintas de 10 t por nível' }, 'clerk');
  assert.equal(l.status, 201, JSON.stringify(l.body));
  assert.deepEqual([l.body.lashingNotes, l.body.lashingFile], ['4 cintas de 10 t por nível', 'peacao.png']);
  const f = await raw(`/roro/vehicles/${m.body.id}/lashing-file`, 'clerk');
  assert.deepEqual([f.status, f.type], [200, 'image/png']);
});
