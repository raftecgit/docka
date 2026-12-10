/**
 * Ro-Ro / Terminal de Veículos — fundação (R0):
 *  - VIN: formato, dígito verificador (ISO 3779), fabricante pelo WMI, carga sem VIN;
 *  - aviso, alteração (travada depois da chegada), cancelamento e novo aviso do mesmo VIN;
 *  - pátio: faixa com capacidade em CEU e em metros (folga entre para-choques), faixa bloqueada;
 *  - histórico imutável; bloqueios por tipo e permissão; liberação aduaneira com documento;
 *  - estrutura do pátio e quem pode mexer.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { vinCheckDigit } from '@docka/shared';
import { call, login, T1 } from './helpers';

const skip = !process.env.DATABASE_ADMIN_URL && 'defina DATABASE_ADMIN_URL';
const F = 'f1111111-0000-0000-0000-000000000003';
let db: Client;
const ck: Record<string, string> = {};
let blockId = '';
const vin = (n: number) => {
  const raw = `9BWE2E000SP${900000 + n}`;
  return raw.slice(0, 8) + vinCheckDigit(raw) + raw.slice(9);
};
const wrongDigit = (v: string) => v.slice(0, 8) + (v[8] === '1' ? '2' : '1') + v.slice(9);
const base = { facilityId: F, unitType: 'car', flow: 'export' };

async function purge() {
  await db.query(`SET app.allow_purge = 'on'`);
  const ids = `SELECT id FROM cargo_vehicles WHERE vin LIKE '9BWE2E%' OR vin LIKE 'E2E-%'`;
  await db.query(`DELETE FROM vehicle_events WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM vehicle_holds WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM cargo_vehicles WHERE vin LIKE '9BWE2E%' OR vin LIKE 'E2E-%'`);
  await db.query(`RESET app.allow_purge`);
  await db.query(`DELETE FROM storage_units WHERE facility_id = $1 AND code LIKE 'E2E%' AND unit_type = 'vehicle_lane'`, [F]);
  await db.query(`DELETE FROM storage_units WHERE facility_id = $1 AND code LIKE 'E2E%' AND unit_type = 'vehicle_block'`, [F]);
  await db.query(`DELETE FROM storage_units WHERE facility_id = $1 AND code LIKE 'E2E%' AND unit_type = 'vehicle_zone'`, [F]);
  await db.query(`DELETE FROM storage_units WHERE facility_id = $1 AND code LIKE 'E2E%' AND unit_type = 'vehicle_park'`, [F]);
}

before(async () => {
  if (skip) return;
  db = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await db.connect();
  await purge();
  ck.sup = await login('roro@docka.dev');
  ck.clerk = await login('conferente@docka.dev');
  ck.imp = await login('importador@docka.dev');
  blockId = (await db.query(`SELECT id FROM storage_units WHERE facility_id = $1 AND code = 'EXP-A1'`, [F])).rows[0].id;
});
after(async () => {
  if (skip) return;
  await purge();
  await db.end();
});

const post = (who: string, path: string, body: unknown) => call(path, { method: 'POST', cookie: ck[who], body });
const lane = async (code: string, ceu: number | null, len: number | null) => {
  const r = await post('sup', '/roro/yard/units', { facilityId: F, kind: 'lane', parentId: blockId, code, ceuCapacity: ceu, laneLengthM: len });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.id as string;
};

test('acesso: só quem tem roro.view; conferente não mexe no pátio', { skip }, async () => {
  assert.equal((await call(`/roro/vehicles?facilityId=${F}`, { cookie: ck.imp })).status, 403);
  assert.equal((await call(`/roro/vehicles?facilityId=${F}`, { cookie: ck.clerk })).status, 200);
  assert.equal((await post('clerk', '/roro/yard/units', { facilityId: F, kind: 'park', code: 'E2EX' })).status, 403);
  const f = (await call('/roro/facilities', { cookie: ck.sup })).body;
  assert.deepEqual(f.map((x: any) => x.code), ['STS03']);
  // instalação que não é Ro-Ro
  const bad = await call('/roro/vehicles?facilityId=f1111111-0000-0000-0000-000000000001', { cookie: ck.sup });
  assert.equal(bad.status, 400);
});

test('VIN: formato, dígito verificador, WMI e carga sem VIN', { skip }, async () => {
  const chk = (await call(`/roro/vin-check?vin=${vin(1).toLowerCase()}`, { cookie: ck.clerk })).body;
  assert.deepEqual([chk.format, chk.checkDigitOk, chk.make], [true, true, 'Volkswagen']);
  const fmt = await post('clerk', '/roro/vehicles', { ...base, vin: 'ABC123' });
  assert.equal(fmt.body.fields.vin, 'roro.errors.vinFormat');
  const io = await post('clerk', '/roro/vehicles', { ...base, vin: 'IBWE2E001SP900001' });
  assert.equal(io.body.fields.vin, 'roro.errors.vinFormat');
  const dig = await post('clerk', '/roro/vehicles', { ...base, vin: wrongDigit(vin(1)) });
  assert.equal(dig.body.fields.vin, 'roro.errors.vinCheckDigit');
  const ok = await post('clerk', '/roro/vehicles', { ...base, vin: `${vin(1).slice(0, 4)}-${vin(1).slice(4)}`, model: 'Polo', lengthM: '4,125', widthM: 1.55, pod: 'bezee' });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.deepEqual([ok.body.vin, ok.body.make, ok.body.ceu, ok.body.status, ok.body.pod], [vin(1), 'Volkswagen', 1, 'expected', 'BEZEE']);
  assert.equal(ok.body.events[0].type, 'advised');
  const dup = await post('clerk', '/roro/vehicles', { ...base, vin: vin(1) });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.fields.vin, 'roro.errors.vinExists');
  const tmp = await post('clerk', '/roro/vehicles', { ...base, vin: 'E2E-MAQ-01', tempId: true, unitType: 'high_heavy' });
  assert.equal(tmp.status, 201);
  assert.deepEqual([tmp.body.tempId, tmp.body.ceu, tmp.body.checkDigitOk], [true, 6, null]);
  const port = await post('clerk', '/roro/vehicles', { ...base, vin: vin(2), pod: 'XXZZZ' });
  assert.equal(port.body.fields.pod, 'roro.errors.portUnknown');
});

test('aviso: alterar, cancelar e avisar de novo o mesmo VIN', { skip }, async () => {
  const v = (await post('sup', '/roro/vehicles', { ...base, vin: vin(3), model: 'Nivus' })).body;
  const u = await call(`/roro/vehicles/${v.id}`, { method: 'PATCH', cookie: ck.sup, body: { model: 'Nivus Highline', unitType: 'van', freeDays: 10 } });
  assert.equal(u.status, 200, JSON.stringify(u.body));
  assert.deepEqual([u.body.model, u.body.unitType, u.body.ceu, u.body.freeDays], ['Nivus Highline', 'van', 1.8, 10]);
  assert.equal(u.body.events[0].type, 'updated');
  assert.deepEqual(Object.keys(u.body.events[0].data.changes).sort(), ['freeDays', 'model', 'unitType']);
  const hold = await post('sup', `/roro/vehicles/${v.id}/holds`, { holdType: 'line', reason: 'Booking a confirmar' });
  assert.equal(hold.status, 201);
  assert.equal((await post('sup', `/roro/vehicles/${v.id}/cancel`, { reason: 'x' })).body.fields.reason, 'validation.required');
  const c = await post('sup', `/roro/vehicles/${v.id}/cancel`, { reason: 'Duplicado no manifesto' });
  assert.equal(c.status, 201);
  assert.equal(c.body.status, 'cancelled');
  assert.ok(c.body.holdList.every((h: any) => h.releasedAt), 'bloqueios preventivos liberados');
  assert.deepEqual(c.body.events[0].data.releasedHolds, ['line']);
  assert.equal((await post('sup', `/roro/vehicles/${v.id}/cancel`, { reason: 'de novo' })).status, 409);
  const again = await post('sup', '/roro/vehicles', { ...base, vin: vin(3) });
  assert.equal(again.status, 201, 'novo aviso do mesmo VIN depois de cancelado');
  assert.notEqual(again.body.id, v.id);
});

test('pátio: CEU, metros com folga, faixa bloqueada e movimentação', { skip }, async () => {
  const small = await lane('E2E-L1', 3, 100);
  const short = await lane('E2E-L2', 50, 9);
  const cars = [];
  for (const n of [4, 5, 6]) cars.push((await post('clerk', '/roro/vehicles', { ...base, vin: vin(n), lengthM: 4.5, widthM: 1.8 })).body);
  assert.equal(cars[0].ceu, 1.27);
  // estacionar o primeiro: vira "no pátio" com recebido + estacionado
  const p1 = await post('clerk', `/roro/vehicles/${cars[0].id}/move`, { laneId: small });
  assert.equal(p1.status, 201, JSON.stringify(p1.body));
  assert.equal(p1.body.status, 'in_yard');
  assert.deepEqual(p1.body.events.slice(0, 2).map((e: any) => e.type), ['parked', 'received']);
  assert.ok(p1.body.arrivedAt);
  await post('clerk', `/roro/vehicles/${cars[1].id}/move`, { laneId: small });
  const full = await post('clerk', `/roro/vehicles/${cars[2].id}/move`, { laneId: small });
  assert.equal(full.status, 400);
  assert.equal(full.body.fields.laneId, 'roro.errors.laneFullCeu');
  assert.match(full.body.message, /E2E-L1.*0,5 CEU/);
  // 9 m: um carro de 4,5 m + 0,5 m de folga cabe; o segundo não
  assert.equal((await post('clerk', `/roro/vehicles/${cars[2].id}/move`, { laneId: short })).status, 201);
  const long = await post('clerk', `/roro/vehicles/${cars[1].id}/move`, { laneId: short });
  assert.equal(long.body.fields.laneId, 'roro.errors.laneFullLength');
  assert.equal((await post('clerk', `/roro/vehicles/${cars[1].id}/move`, { laneId: small })).body.fields.laneId, 'roro.errors.sameLane');
  // faixa bloqueada
  const blocked = (await db.query(`SELECT id FROM storage_units WHERE facility_id = $1 AND code = 'EXP-A2-06'`, [F])).rows[0].id;
  assert.equal((await post('clerk', `/roro/vehicles/${cars[1].id}/move`, { laneId: blocked })).body.fields.laneId, 'roro.errors.laneBlocked');
  // mover de faixa preserva a anterior no histórico
  const big = await lane('E2E-L3', 20, 80);
  const m = await post('clerk', `/roro/vehicles/${cars[1].id}/move`, { laneId: big, notes: 'reorganização' });
  assert.equal(m.body.events[0].type, 'moved');
  assert.equal(m.body.events[0].fromUnit.split(' › ').pop(), 'E2E-L1');
  assert.equal(m.body.events[0].unit.split(' › ').pop(), 'E2E-L3');
  // depois da chegada só placa, cor, chave e free days mudam
  const locked = await call(`/roro/vehicles/${cars[1].id}`, { method: 'PATCH', cookie: ck.clerk, body: { model: 'Outro' } });
  assert.equal(locked.body.fields.model, 'roro.errors.lockedAfterArrival');
  const key = await call(`/roro/vehicles/${cars[1].id}`, { method: 'PATCH', cookie: ck.clerk, body: { keyTag: 'KT-E2E', keyCount: 2 } });
  assert.equal(key.body.events[0].type, 'key');
  assert.equal((await post('clerk', `/roro/vehicles/${cars[1].id}/cancel`, { reason: 'não pode' })).status, 409);
  // a faixa mostra o uso; não dá para reduzir abaixo dele nem desativar com veículos
  const y = (await call(`/roro/yard?facilityId=${F}`, { cookie: ck.clerk })).body;
  const l1 = y.flatMap(function f(n: any): any[] { return [...n.lanes, ...n.children.flatMap(f)]; }).find((l: any) => l.code === 'E2E-L1');
  assert.deepEqual([l1.vehicles, l1.usedCeu, l1.usedM], [1, 1.3, 5]);
  const below = await call(`/roro/yard/units/${small}`, { method: 'PATCH', cookie: ck.sup, body: { ceuCapacity: 1 } });
  assert.equal(below.body.fields.ceuCapacity, 'roro.errors.belowUsage');
  const off = await call(`/roro/yard/units/${small}`, { method: 'PATCH', cookie: ck.sup, body: { status: 'inactive' } });
  assert.equal(off.body.fields.status, 'roro.errors.laneNotEmpty');
  const lv = (await call(`/roro/yard/lanes/${small}`, { cookie: ck.clerk })).body;
  assert.deepEqual(lv.map((x: any) => x.vin), [vin(4)]);
  // busca pela cauda do VIN e filtro por faixa
  const tail = (await call(`/roro/vehicles?facilityId=${F}&q=900006`, { cookie: ck.clerk })).body;
  assert.deepEqual(tail.rows.map((x: any) => x.vin), [vin(6)]);
  assert.equal((await call(`/roro/vehicles?facilityId=${F}&laneId=${big}`, { cookie: ck.clerk })).body.total, 1);
});

test('histórico é somente inclusão', { skip }, async () => {
  const id = (await db.query(`SELECT id FROM vehicle_events WHERE vehicle_id IN (SELECT id FROM cargo_vehicles WHERE vin = $1) LIMIT 1`, [vin(4)])).rows[0].id;
  await assert.rejects(db.query(`UPDATE vehicle_events SET event_type = 'loaded' WHERE id = $1`, [id]), /somente inclusão/);
  await assert.rejects(db.query(`DELETE FROM vehicle_events WHERE id = $1`, [id]), /somente inclusão/);
  const g = (await db.query(`SELECT has_table_privilege('app_runtime', 'vehicle_events', 'UPDATE') u, has_table_privilege('app_runtime', 'vehicle_events', 'DELETE') d`)).rows[0];
  assert.deepEqual([g.u, g.d], [false, false]);
});

test('bloqueios: permissão por tipo, liberação aduaneira com documento', { skip }, async () => {
  const v = (await db.query(`SELECT id FROM cargo_vehicles WHERE vin = $1`, [vin(4)])).rows[0].id;
  const no = await post('clerk', `/roro/vehicles/${v}/holds`, { holdType: 'customs', reason: 'Sem DI' });
  assert.equal(no.status, 403);
  const h = await post('sup', `/roro/vehicles/${v}/holds`, { holdType: 'customs', reason: 'Aguardando DUE' });
  assert.equal(h.status, 201);
  assert.deepEqual(h.body.holds, ['customs']);
  assert.equal((await db.query(`SELECT customs_released FROM cargo_vehicles WHERE id = $1`, [v])).rows[0].customs_released, false);
  assert.equal((await post('sup', `/roro/vehicles/${v}/holds`, { holdType: 'customs', reason: 'outra vez' })).body.fields.holdType, 'roro.errors.holdExists');
  const hold = h.body.holdList.find((x: any) => x.type === 'customs');
  assert.equal(hold.canRelease, true);
  assert.equal((await post('clerk', `/roro/holds/${hold.id}/release`, {})).status, 403);
  const nodoc = await post('sup', `/roro/holds/${hold.id}/release`, { notes: 'ok' });
  assert.equal(nodoc.body.fields.docNumber, 'roro.errors.customsDocRequired');
  const half = await post('sup', `/roro/holds/${hold.id}/release`, { docType: 'DUE' });
  assert.equal(half.body.fields.docNumber, 'validation.required');
  const r = await post('sup', `/roro/holds/${hold.id}/release`, { docType: 'DUE', docNumber: '26BR000123456-7' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.holds, []);
  assert.equal(r.body.events[0].type, 'released');
  const row = (await db.query(`SELECT customs_released, customs_doc_number FROM cargo_vehicles WHERE id = $1`, [v])).rows[0];
  assert.deepEqual([row.customs_released, row.customs_doc_number], [true, '26BR000123456-7']);
  assert.equal((await post('sup', `/roro/holds/${hold.id}/release`, { docType: 'DUE', docNumber: '1' })).status, 409);
  // resumo e filtro por bloqueio
  const s = (await call(`/roro/summary?facilityId=${F}`, { cookie: ck.clerk })).body;
  assert.ok(s.activeHolds.customs >= 1 && s.ceuCapacity > 0);
  const held = (await call(`/roro/vehicles?facilityId=${F}&hold=damage`, { cookie: ck.clerk })).body;
  assert.ok(held.rows.every((x: any) => x.holds.includes('damage')) && held.total >= 1);
});

test('estrutura do pátio: níveis, pai certo e código único', { skip }, async () => {
  const park = await post('sup', '/roro/yard/units', { facilityId: F, kind: 'park', code: 'e2e-p', name: 'Teste' });
  assert.equal(park.status, 201);
  const wrong = await post('sup', '/roro/yard/units', { facilityId: F, kind: 'block', parentId: park.body.id, code: 'E2E-B' });
  assert.equal(wrong.body.fields.parentId, 'roro.errors.wrongParent');
  const zone = await post('sup', '/roro/yard/units', { facilityId: F, kind: 'zone', parentId: park.body.id, code: 'E2E-Z' });
  const block = await post('sup', '/roro/yard/units', { facilityId: F, kind: 'block', parentId: zone.body.id, code: 'E2E-B', covered: true });
  assert.equal(block.status, 201);
  const noCap = await post('sup', '/roro/yard/units', { facilityId: F, kind: 'lane', parentId: block.body.id, code: 'E2E-BL1' });
  assert.equal(noCap.body.fields.ceuCapacity, 'roro.errors.laneCapacity');
  assert.equal((await post('sup', '/roro/yard/units', { facilityId: F, kind: 'lane', parentId: block.body.id, code: 'EXP-A1-01', ceuCapacity: 5 })).body.fields.code, 'roro.errors.codeTaken');
  assert.equal((await post('sup', '/roro/yard/units', { facilityId: F, kind: 'lane', parentId: block.body.id, code: 'E2E-BL1', laneLengthM: 40 })).status, 201);
  const off = await call(`/roro/yard/units/${zone.body.id}`, { method: 'PATCH', cookie: ck.sup, body: { status: 'inactive' } });
  assert.equal(off.body.fields.status, 'roro.errors.hasChildren');
  const y = (await call(`/roro/yard?facilityId=${F}`, { cookie: ck.sup })).body;
  const p = y.find((n: any) => n.code === 'E2E-P');
  assert.equal(p.children[0].children[0].lanes[0].path, 'E2E-P › E2E-Z › E2E-B › E2E-BL1');
});
