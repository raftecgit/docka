/**
 * Ro-Ro R3 — pátio, chaves e ocorrências:
 *  - movimentação com posição na faixa, motorista e GPS no histórico; célula disputada sinalizada (não impedida);
 *  - busca do pátio por últimos dígitos e por situação; achar o veículo pelo que foi lido;
 *  - ocorrências: uma aberta por tipo, resolver uma vez;
 *  - claviculário: gancho livre automático, gancho ocupado, cheio, não diminui abaixo do uso;
 *  - entrega em lote com recibo; cegonha não leva chave de veículo bloqueado; devolução; extravio abre "sem chave".
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { vinCheckDigit } from '@docka/shared';
import { API, call, login } from './helpers';

const skip = !process.env.DATABASE_ADMIN_URL && 'defina DATABASE_ADMIN_URL';
const F = 'f1111111-0000-0000-0000-000000000003';
let db: Client;
const ck: Record<string, string> = {};
const id: Record<number, string> = {};
const lane: Record<string, string> = {};
let box = '';
const vin = (n: number) => {
  const raw = `9BWY2E000SP${700000 + n}`;
  return raw.slice(0, 8) + vinCheckDigit(raw) + raw.slice(9);
};
const post = (who: string, path: string, body: unknown) => call(path, { method: 'POST', cookie: ck[who], body });

async function purge() {
  const ids = `SELECT id FROM cargo_vehicles WHERE vin LIKE '9BWY2E%'`;
  await db.query(`DELETE FROM roro_key_receipt_items WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM roro_key_receipts WHERE party_name LIKE 'E2E %'`);
  await db.query(`DELETE FROM vehicle_troubles WHERE vehicle_id IN (${ids})`);
  await db.query(`SET app.allow_purge = 'on'`);
  await db.query(`DELETE FROM vehicle_events WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM vehicle_holds WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM cargo_vehicles WHERE vin LIKE '9BWY2E%'`);
  await db.query(`RESET app.allow_purge`);
  await db.query(`DELETE FROM roro_key_boxes WHERE facility_id = $1 AND code LIKE 'E2E-%'`, [F]);
}

before(async () => {
  if (skip) return;
  db = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await db.connect();
  await purge();
  ck.sup = await login('roro@docka.dev');
  ck.clerk = await login('conferente@docka.dev');
  for (const c of ['EXP-A2-04', 'EXP-A2-05']) lane[c] = (await db.query(`SELECT id FROM storage_units WHERE facility_id = $1 AND code = $2`, [F, c])).rows[0].id;
  for (const n of [1, 2, 3, 4, 5]) {
    const r = await post('sup', '/roro/vehicles', { facilityId: F, vin: vin(n), unitType: 'car', flow: 'export', pod: 'BEZEE', keyTag: `E2E-K${n}`, keyCount: 2 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    id[n] = r.body.id;
  }
});
after(async () => {
  if (skip) return;
  await purge();
  await db.end();
});

test('movimentação: posição, motorista e GPS no histórico; célula disputada sinalizada', { skip }, async () => {
  const half = await post('clerk', `/roro/vehicles/${id[1]}/move`, { laneId: lane['EXP-A2-04'], lat: -23.9 });
  assert.equal(half.body.fields.lat, 'roro.yard.errors.gps');
  const m1 = await post('clerk', `/roro/vehicles/${id[1]}/move`, { laneId: lane['EXP-A2-04'], slot: 1, driver: 'Pedro', lat: -23.928, lng: '-46,322' });
  assert.equal(m1.status, 201, JSON.stringify(m1.body));
  assert.deepEqual([m1.body.yardSlot, m1.body.yardGps, m1.body.duplicateOf], [1, { lat: -23.928, lng: -46.322 }, []]);
  const ev = m1.body.events.find((e: any) => e.type === 'parked');
  assert.deepEqual([ev.data.slot, ev.data.driver, ev.data.gps], [1, 'Pedro', { lat: -23.928, lng: -46.322 }]);
  // mesma faixa, outra posição: vale como troca; mesma posição: recusa
  assert.equal((await post('clerk', `/roro/vehicles/${id[1]}/move`, { laneId: lane['EXP-A2-04'], slot: 1 })).body.fields.laneId, 'roro.errors.sameLane');
  const m2 = await post('clerk', `/roro/vehicles/${id[2]}/move`, { laneId: lane['EXP-A2-04'], slot: 1 });
  assert.deepEqual(m2.body.duplicateOf, [vin(1)], 'outro registro na mesma posição');
  assert.equal(m2.body.yardGps, null, 'sem GPS nesta alocação');
  await post('clerk', `/roro/vehicles/${id[3]}/move`, { laneId: lane['EXP-A2-05'] });

  const dup = await call(`/roro/yard/search?facilityId=${F}&flag=duplicate&unitId=${lane['EXP-A2-04']}`, { cookie: ck.clerk });
  assert.deepEqual(dup.body.rows.map((r: any) => r.vin).sort(), [vin(1), vin(2)].sort());
  assert.ok(dup.body.rows[0].flags.includes('duplicate') && !dup.body.rows[0].flags.includes('ready'), 'disputado não está pronto');
  const s = await call(`/roro/yard/search?facilityId=${F}&q=${vin(3).slice(-6)}`, { cookie: ck.clerk });
  assert.equal(s.body.total, 1);
  assert.deepEqual(s.body.rows[0].flags, ['allocated'], 'exportação sem escala ainda não está pronta');
  const yard = (await call(`/roro/yard?facilityId=${F}`, { cookie: ck.clerk })).body;
  const l = yard.flatMap((p: any) => p.children.flatMap((z: any) => z.children.flatMap((b: any) => b.lanes))).find((x: any) => x.code === 'EXP-A2-04');
  assert.equal(l.duplicates, 2);

  const f = await call(`/roro/find?facilityId=${F}&read=${vin(2).slice(-5)}`, { cookie: ck.clerk });
  assert.deepEqual([f.body.length, f.body[0].slot, f.body[0].key], [1, 1, null]);
});

test('ocorrências: uma aberta por tipo, resolver uma vez, aparece na busca', { skip }, async () => {
  const a = await post('clerk', `/roro/vehicles/${id[3]}/troubles?source=mobile`, { kind: 'wont_start', notes: 'Bateria' });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal(a.body.troubles[0].kind, 'wont_start');
  assert.equal((await post('clerk', `/roro/vehicles/${id[3]}/troubles`, { kind: 'wont_start' })).body.fields.kind, 'roro.trouble.errors.exists');
  assert.equal((await post('clerk', `/roro/vehicles/${id[3]}/troubles`, { kind: 'xx' })).body.fields.kind, 'validation.required');
  const s = await call(`/roro/yard/search?facilityId=${F}&flag=trouble&q=${vin(3).slice(-6)}`, { cookie: ck.sup });
  assert.deepEqual(s.body.rows[0].troubles, ['wont_start']);
  const list = await call(`/roro/troubles?facilityId=${F}&kind=wont_start`, { cookie: ck.sup });
  const tr = list.body.find((x: any) => x.vin === vin(3));
  assert.equal(tr.position.endsWith('EXP-A2-05'), true);
  assert.equal((await post('clerk', `/roro/troubles/${tr.id}/resolve`, { resolution: 'ok' })).body.fields.resolution, 'validation.required');
  const r = await post('clerk', `/roro/troubles/${tr.id}/resolve`, { resolution: 'Bateria recarregada' });
  assert.equal(r.status, 201);
  assert.equal(r.body.troubles[0].resolution, 'Bateria recarregada');
  assert.equal((await post('clerk', `/roro/troubles/${tr.id}/resolve`, { resolution: 'De novo' })).body.code, 'roro.trouble.errors.resolved');
  const evs = r.body.events.filter((e: any) => e.type === 'trouble').map((e: any) => !!e.data.resolved);
  assert.deepEqual(evs, [true, false]);
  assert.equal((await call(`/roro/troubles?facilityId=${F}&status=resolved`, { cookie: ck.sup })).body.some((x: any) => x.id === tr.id), true);
});

test('claviculário: gancho livre, ocupado, cheio e tamanho mínimo', { skip }, async () => {
  assert.equal((await post('clerk', '/roro/keys/boxes', { facilityId: F, code: 'E2E-KB', slots: 3 })).status, 403);
  const b = await post('sup', '/roro/keys/boxes', { facilityId: F, code: 'e2e-kb', name: 'Teste', slots: 3 });
  assert.equal(b.status, 201, JSON.stringify(b.body));
  box = b.body.id;
  assert.deepEqual([b.body.code, b.body.places.length, b.body.used], ['E2E-KB', 3, 0]);
  assert.equal((await post('sup', '/roro/keys/boxes', { facilityId: F, code: 'E2E-KB', slots: 3 })).body.fields.code, 'roro.errors.codeTaken');

  const s1 = await post('clerk', `/roro/vehicles/${id[1]}/key/store`, { boxId: box, fromParty: 'Cegonha Rodocar' });
  assert.deepEqual(s1.body, { box: 'E2E-KB', slot: 1 });
  assert.equal((await post('clerk', `/roro/vehicles/${id[2]}/key/store`, { boxId: box, slot: 1 })).body.fields.slot, 'roro.keys.errors.slotTaken');
  assert.equal((await post('clerk', `/roro/vehicles/${id[2]}/key/store`, { boxId: box, slot: 9 })).body.fields.slot, 'roro.keys.errors.slotRange');
  assert.deepEqual((await post('clerk', `/roro/vehicles/${id[2]}/key/store`, { boxId: box, slot: 3 })).body, { box: 'E2E-KB', slot: 3 });
  assert.deepEqual((await post('clerk', `/roro/vehicles/${id[3]}/key/store`, { boxId: box })).body, { box: 'E2E-KB', slot: 2 });
  assert.equal((await post('clerk', `/roro/vehicles/${id[4]}/key/store`, { boxId: box })).body.fields.boxId, 'roro.keys.errors.boxFull');
  const shrink = await call(`/roro/keys/boxes/${box}`, { method: 'PATCH', cookie: ck.sup, body: { slots: 2 } });
  assert.equal(shrink.body.fields.slots, 'roro.keys.errors.slotsInUse');
  assert.equal((await call(`/roro/keys/boxes/${box}`, { method: 'PATCH', cookie: ck.sup, body: { active: false } })).body.fields.active, 'roro.keys.errors.boxNotEmpty');
  const grow = await call(`/roro/keys/boxes/${box}`, { method: 'PATCH', cookie: ck.sup, body: { slots: 5 } });
  assert.deepEqual([grow.body.slots, grow.body.name, grow.body.used], [5, 'Teste', 3], 'PATCH só muda o que veio');
  const v1 = (await call(`/roro/vehicles/${id[1]}`, { cookie: ck.clerk })).body;
  assert.deepEqual([v1.keyBox.code, v1.keySlot, v1.keyLocation], ['E2E-KB', 1, 'E2E-KB · 1']);
  assert.deepEqual(v1.events.find((e: any) => e.type === 'key').data.action, 'received');
});

test('entrega com recibo, cegonha x bloqueio, devolução e extravio', { skip }, async () => {
  await post('sup', `/roro/vehicles/${id[2]}/holds`, { holdType: 'line', reason: 'Frete a pagar' });
  const held = await post('clerk', '/roro/keys/handover', { facilityId: F, vehicleIds: [id[1], id[2]], partyKind: 'carrier', partyName: 'E2E Carlos' });
  assert.equal(held.body.fields.vehicleIds, 'roro.keys.errors.held');
  assert.match(held.body.message, new RegExp(vin(2)));
  assert.equal((await post('clerk', '/roro/keys/handover', { facilityId: F, vehicleIds: [], partyKind: 'carrier', partyName: 'E2E Carlos' })).body.fields.vehicleIds, 'roro.keys.errors.noVehicles');

  const h = await post('clerk', '/roro/keys/handover', { facilityId: F, vehicleIds: [id[1], id[3]], partyKind: 'carrier', partyName: 'E2E Carlos', partyDoc: '123', plate: 'rtc4e21' });
  assert.equal(h.status, 201, JSON.stringify(h.body));
  assert.match(h.body.number, /^CH\d{2}-\d{6}$/);
  assert.deepEqual([h.body.vehicles, h.body.plate, h.body.partyKind], [2, 'RTC4E21', 'carrier']);
  const out = (await call(`/roro/keys/vehicles?facilityId=${F}&place=out&q=${vin(1).slice(-6)}`, { cookie: ck.clerk })).body;
  assert.deepEqual([out.length, out[0].holder, out[0].box], [1, 'E2E Carlos', null]);
  assert.equal((await post('clerk', '/roro/keys/handover', { facilityId: F, vehicleIds: [id[1]], partyKind: 'driver', partyName: 'E2E Outro' })).body.fields.vehicleIds, 'roro.keys.errors.keyOut');
  // o gancho liberado pode ser usado por outro
  assert.deepEqual((await post('clerk', `/roro/vehicles/${id[4]}/key/store`, { boxId: box, slot: 1 })).body, { box: 'E2E-KB', slot: 1 });

  const pdf = await fetch(`${API}/roro/keys/receipts/${h.body.id}/receipt.pdf`, { headers: { Cookie: ck.clerk } });
  assert.equal(pdf.status, 200);
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
  const v1 = (await call(`/roro/vehicles/${id[1]}`, { cookie: ck.clerk })).body;
  const ho = v1.events.find((e: any) => e.type === 'key' && e.data.action === 'handed_over').data;
  assert.deepEqual([ho.to, ho.from, ho.receipt], ['E2E Carlos', 'E2E-KB · 1', h.body.number]);

  // devolução: volta para o próximo gancho livre e registra de quem
  const back = await post('clerk', `/roro/vehicles/${id[1]}/key/store`, { boxId: box });
  assert.deepEqual(back.body, { box: 'E2E-KB', slot: 2 }, 'gancho 2 ficou livre com a entrega do outro carro');
  const v1b = (await call(`/roro/vehicles/${id[1]}`, { cookie: ck.clerk })).body;
  assert.deepEqual([v1b.keyHolder, v1b.events.find((e: any) => e.type === 'key').data.action, v1b.events.find((e: any) => e.type === 'key').data.from], [null, 'returned', 'E2E Carlos']);

  // extravio → "sem chave"; guardar de novo fecha
  assert.equal((await post('clerk', `/roro/vehicles/${id[5]}/key/missing`, { notes: 'Não está no carro' })).status, 201);
  let v5 = (await call(`/roro/vehicles/${id[5]}`, { cookie: ck.clerk })).body;
  assert.deepEqual(v5.troubles.map((x: any) => [x.kind, x.resolvedAt]), [['no_key', null]]);
  assert.equal((await post('clerk', '/roro/keys/handover', { facilityId: F, vehicleIds: [id[5]], partyKind: 'driver', partyName: 'E2E Ana' })).status, 201, 'sem local registrado ainda pode ser entregue');
  assert.equal((await post('clerk', `/roro/vehicles/${id[5]}/key/store`, { boxId: box })).status, 201);
  v5 = (await call(`/roro/vehicles/${id[5]}`, { cookie: ck.clerk })).body;
  assert.ok(v5.troubles[0].resolvedAt, 'guardar a chave resolve "sem chave"');
  const list = (await call(`/roro/keys/receipts?facilityId=${F}`, { cookie: ck.sup })).body;
  assert.ok(list.some((r: any) => r.id === h.body.id && r.vehicles === 2));
  const kb = (await call(`/roro/keys/boxes/${box}`, { cookie: ck.sup })).body;
  assert.deepEqual(kb.places.filter((p: any) => p.vehicle).map((p: any) => [p.slot, p.vehicle.vin]), [[1, vin(4)], [2, vin(1)], [3, vin(2)], [4, vin(5)]]);
});
