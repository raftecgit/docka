/** Granéis sólidos: classificação, tombadores, silos, bicas e tulhas. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, login, STS01 } from './helpers';

let ana = '';
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const at = (hhmm: string) => `${today}T${hhmm}:00-03:00`;
const post = (path: string, body: unknown = {}) => call(path, { method: 'POST', cookie: ana, body });
const board = async () => (await call(`/dry-bulk?facilityId=${STS01}&date=${today}`, { cookie: ana })).body;
const point = (b: any, code: string) => b.points.find((p: any) => p.code === code);
const silo = (b: any, code: string) => b.silos.find((s: any) => s.code === code);
let opts: any;
const product = (code: string) => opts.products.find((p: any) => p.code === code).id;
const owner = (label: string) => opts.owners.find((p: any) => p.label === label).id;

before(async () => {
  ana = await login('ana@docka.dev', { facilityId: STS01 });
  opts = (await call('/dry-bulk/options', { cookie: ana })).body;
});

test('grãos: quadro do dia com tombadores, bicas, silos e alertas', async () => {
  const r = await call(`/dry-bulk?facilityId=${STS01}&date=${today}`, { cookie: ana });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const b = r.body;
  assert.deepEqual(b.points.map((p: any) => p.code), ['T1', 'T2', 'T3', 'SE-01', 'SE-02', 'TU-01', 'TU-02']);
  assert.equal(point(b, 'T3').status, 'maintenance');
  assert.equal(point(b, 'T1').unit, 'SA-02');
  assert.equal(point(b, 'T1').hopper, 'M1');
  assert.equal(b.silos.filter((s: any) => s.kind === 'silo').length, 6);
  assert.equal(silo(b, 'SE-01').source, 'SA-01');
  assert.ok(b.kpis.alerts.some((a: any) => a.code === 'SA-04'));
  assert.deepEqual(b.kpis.dumpersDown, ['T3']);
  assert.ok(opts.products.length >= 4 && opts.owners.length > 0);
});

test('grãos: validação e permissão', async () => {
  const bad = await post('/dry-bulk/ops', { facilityId: STS01, direction: 'unload', scheduledAt: at('18:00'), vehiclePlate: 'x', plannedT: 200 });
  assert.equal(bad.status, 400);
  assert.ok(bad.body.fields.vehiclePlate && bad.body.fields.productId && bad.body.fields.plannedT, JSON.stringify(bad.body.fields));
  const liquid = (await call('/liquid-bulk/options', { cookie: ana })).body.products[0].id;
  const wrong = await post('/dry-bulk/ops', { facilityId: STS01, direction: 'unload', scheduledAt: at('18:00'), vehiclePlate: 'GRT1A23', productId: liquid, plannedT: 30 });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.fields.productId, 'catalog.invalidRef');
  const carlos = await login('carlos@docka.dev', { facilityId: STS01 });
  assert.equal((await call(`/dry-bulk?facilityId=${STS01}&date=${today}`, { cookie: carlos })).status, 403);
});

test('recebimento: balança, laudo com desconto, tombador, silo e balança de saída', async () => {
  const c = await post('/dry-bulk/ops', {
    facilityId: STS01,
    direction: 'unload',
    scheduledAt: at('18:10'),
    vehiclePlate: 'grt-2b34',
    productId: product('MILHO'),
    ownerCompanyId: owner('Coop. Planalto'),
    document: 'NF-e 7.001',
    plannedT: 30,
  });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.match(c.body.number, /^GR-\d{4}$/);
  assert.equal(c.body.plate, 'GRT2B34');
  assert.equal(c.body.owner, 'Coop. Planalto');
  const id = c.body.id;
  assert.equal((await post(`/dry-bulk/ops/${id}/classify`, { moisture: 13, impurity: 0.5, damaged: 2 })).body.code, 'operations.errors.notArrived');
  assert.equal((await post(`/dry-bulk/ops/${id}/arrive`, { weightKg: 100 })).status, 400);
  const arr = await post(`/dry-bulk/ops/${id}/arrive`, { weightKg: 46000 });
  assert.equal(arr.body.status, 'waiting');
  assert.equal(arr.body.grossKg, 46000);

  let b = await board();
  assert.equal((await post(`/dry-bulk/ops/${id}/call`, { equipmentId: point(b, 'T2').id })).body.code, 'drybulk.errors.classifyFirst');
  const cl = await post(`/dry-bulk/ops/${id}/classify`, { moisture: 15, impurity: 0.8, damaged: 3 });
  assert.equal(cl.status, 201, JSON.stringify(cl.body));
  assert.equal(cl.body.sample.decision, 'send_to_dryer');
  assert.equal(cl.body.sample.discountPct, 1.5);
  assert.equal(cl.body.sample.withinSpec, false);

  assert.equal((await post(`/dry-bulk/ops/${id}/call`, { equipmentId: point(b, 'T3').id })).body.code, 'operations.errors.equipmentDown');
  assert.equal((await post(`/dry-bulk/ops/${id}/call`, { equipmentId: point(b, 'SE-02').id })).body.code, 'drybulk.errors.wrongPoint');
  assert.equal((await post(`/dry-bulk/ops/${id}/call`, { equipmentId: point(b, 'T1').id })).body.code, 'operations.errors.equipmentBusy');
  const before = silo(b, 'SA-03').stock;
  const run = await post(`/dry-bulk/ops/${id}/call`, { equipmentId: point(b, 'T2').id });
  assert.equal(run.body.status, 'running', JSON.stringify(run.body));
  assert.equal(run.body.unit, 'SA-03');
  b = await board();
  assert.equal(silo(b, 'SA-03').state, 'receiving');
  assert.equal(point(b, 'T2').opId, id);
  // tombador ocupado não entra em manutenção
  assert.equal((await post(`/dry-bulk/points/${point(b, 'T2').id}/status`, { status: 'maintenance', reason: 'Teste' })).body.code, 'operations.errors.equipmentBusy');
  assert.equal((await post(`/dry-bulk/ops/${id}/finish`)).body.code, 'drybulk.errors.nothingDone');
  await post(`/dry-bulk/ops/${id}/step`, { qty: 12 });
  const st = await post(`/dry-bulk/ops/${id}/step`, { qty: 25 });
  assert.equal(st.body.doneQty, 30, 'limitado ao líquido da NF-e');
  assert.equal((await post(`/dry-bulk/ops/${id}/finish`)).body.status, 'weighing');
  b = await board();
  assert.equal(silo(b, 'SA-03').stock, before + 30);
  const hi = await post(`/dry-bulk/ops/${id}/weigh`, { weightKg: 47000 });
  assert.equal(hi.status, 400);
  assert.equal(hi.body.fields.weightKg, 'drybulk.errors.tareAboveGross');
  const done = await post(`/dry-bulk/ops/${id}/weigh`, { weightKg: 16100 });
  assert.equal(done.body.status, 'done');
  assert.equal(done.body.tareKg, 16100);
});

test('recebimento recusado na classificação fica bloqueado', async () => {
  const c = await post('/dry-bulk/ops', { facilityId: STS01, direction: 'unload', scheduledAt: at('18:20'), vehiclePlate: 'GRT3C45', productId: product('SOJA'), plannedT: 35 });
  const id = c.body.id;
  await post(`/dry-bulk/ops/${id}/arrive`, { weightKg: 52000 });
  const cl = await post(`/dry-bulk/ops/${id}/classify`, { moisture: 19.5, impurity: 0.4, damaged: 2 });
  assert.equal(cl.body.sample.decision, 'reject');
  assert.equal(cl.body.state, 'blocked');
  assert.equal(cl.body.blocks[0].code, 'drybulk.blocks.rejected');
  const b = await board();
  assert.equal((await post(`/dry-bulk/ops/${id}/call`, { equipmentId: point(b, 'T2').id })).body.code, 'operations.errors.blocked');
  assert.equal((await post(`/dry-bulk/ops/${id}/cancel`, { reason: 'Recusado na classificação' })).body.status, 'cancelled');
});

test('expedição: tulha sem estoque, enchimento pelo silo, carga e balança de saída', async () => {
  let b = await board();
  const tu2 = silo(b, 'TU-02');
  const planned = Math.min(80, Math.floor(tu2.stock) + 20);
  const fill = Math.round((planned - tu2.stock + 5) * 10) / 10;
  const c = await post('/dry-bulk/ops', { facilityId: STS01, direction: 'load', scheduledAt: at('18:30'), vehiclePlate: 'GRT4D56', productId: product('SOJA'), plannedT: planned, document: 'Ordem 9.001' });
  const id = c.body.id;
  assert.equal((await post(`/dry-bulk/ops/${id}/classify`, { moisture: 12, impurity: 0.5, damaged: 1 })).body.code, 'drybulk.errors.noClassification');
  const arr = await post(`/dry-bulk/ops/${id}/arrive`, { weightKg: 16500 });
  assert.equal(arr.body.tareKg, 16500);
  assert.equal((await post(`/dry-bulk/ops/${id}/call`, { equipmentId: point(b, 'SE-02').id })).body.code, 'drybulk.errors.wrongProduct');
  assert.equal((await post(`/dry-bulk/ops/${id}/call`, { equipmentId: point(b, 'TU-02').id })).body.code, 'drybulk.errors.binLow');
  // enche a tulha a partir do SA-02
  const sa2 = silo(b, 'SA-02').stock;
  assert.equal((await post(`/dry-bulk/units/${tu2.id}/fill`, { qty: 500 })).body.code, 'drybulk.errors.siloFull');
  assert.equal((await post(`/dry-bulk/units/${tu2.id}/fill`, { qty: fill })).status, 201);
  b = await board();
  assert.equal(silo(b, 'TU-02').stock, Math.round((tu2.stock + fill) * 10) / 10);
  assert.equal(silo(b, 'SA-02').stock, Math.round((sa2 - fill) * 10) / 10);
  const run = await post(`/dry-bulk/ops/${id}/call`, { equipmentId: point(b, 'TU-02').id });
  assert.equal(run.body.status, 'running', JSON.stringify(run.body));
  await post(`/dry-bulk/ops/${id}/step`, { qty: planned });
  assert.equal((await post(`/dry-bulk/ops/${id}/finish`)).body.status, 'weighing');
  b = await board();
  assert.equal(silo(b, 'TU-02').stock, 5);
  assert.equal((await post(`/dry-bulk/ops/${id}/weigh`, { weightKg: 16000 })).body.fields.weightKg, 'liquids.errors.grossBelowTare');
  const done = await post(`/dry-bulk/ops/${id}/weigh`, { weightKg: 56600 });
  assert.equal(done.body.status, 'done');
});

test('silos: termometria, inventário e tombador em manutenção', async () => {
  let b = await board();
  const sa6 = silo(b, 'SA-06');
  assert.equal((await post(`/dry-bulk/units/${sa6.id}/thermometry`, { temperatureC: 33 })).status, 201);
  b = await board();
  assert.equal(silo(b, 'SA-06').state, 'hot');
  assert.ok(b.kpis.alerts.some((a: any) => a.code === 'SA-06' && a.kind === 'hot'));
  await new Promise((r) => setTimeout(r, 5));
  await post(`/dry-bulk/units/${sa6.id}/thermometry`, { temperatureC: 22 });
  const over = await post(`/dry-bulk/units/${sa6.id}/stock`, { stockT: 9000 });
  assert.equal(over.status, 400);
  assert.equal(over.body.fields.stockT, 'drybulk.errors.overCapacity');
  assert.equal((await post(`/dry-bulk/units/${sa6.id}/stock`, { stockT: 950 })).status, 201);
  b = await board();
  assert.equal(silo(b, 'SA-06').stock, 950);
  const t3 = point(b, 'T3');
  assert.equal((await post(`/dry-bulk/points/${t3.id}/status`, { status: 'available' })).status, 201);
  assert.equal(point(await board(), 'T3').status, 'available');
  assert.equal((await post(`/dry-bulk/points/${t3.id}/status`, { status: 'maintenance', reason: 'Pistão hidráulico em manutenção' })).status, 201);
  assert.equal((await call('/dry-bulk/ops/00000000-0000-0000-0000-000000000000', { cookie: ana })).status, 404);
});
