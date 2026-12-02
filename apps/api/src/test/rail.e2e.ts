/** Terminal ferroviário: composições, contêineres na plataforma, grãos pela bica, descarga de tanques, avarias e liberação. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, login, STS01 } from './helpers';

let ana = '';
let spare = '';
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const at = (hhmm: string) => `${today}T${hhmm}:00-03:00`;
const post = (path: string, body: unknown = {}) => call(path, { method: 'POST', cookie: ana, body });
const board = async () => (await call(`/rail?facilityId=${STS01}&date=${today}`, { cookie: ana })).body;
const wagon = (b: any, number: string) => b.tracks.flatMap((t: any) => t.wagons).find((w: any) => w.number === number);
const train = (b: any, code: string) => b.trains.find((t: any) => t.code === code);
const queueOf = (b: any, code: string) => b.queue[train(b, code).id] ?? [];
const W = (b: any, number: string) => `/rail/wagons/${wagon(b, number).id}`;

before(async () => {
  ana = await login('ana@docka.dev', { facilityId: STS01 });
});

test('ferrovia: quadro do dia com composições, linhas e fila de contêineres', async () => {
  const r = await call(`/rail?facilityId=${STS01}&date=${today}`, { cookie: ana });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const b = r.body;
  assert.deepEqual(b.tracks.map((t: any) => t.code), ['L1', 'L2', 'L3', 'L4']);
  assert.equal(b.tracks[0].equipment, 'RS-02');
  assert.equal(b.tracks[1].unit, 'SE-01');
  assert.equal(b.tracks[2].unit, 'TQ-05');
  const t = train(b, 'TRM-4521');
  assert.equal(t.state, 'forming');
  assert.equal(t.wagons, 12);
  assert.deepEqual(t.locomotives, ['9102', '9117']);
  assert.equal(train(b, 'TRM-4533').state, 'unloading');
  assert.equal(train(b, 'TRM-4540').state, 'planned');
  assert.equal(train(b, 'TRM-4502').state, 'departed');
  assert.equal(queueOf(b, 'TRM-4521').length, 5);
  assert.equal(wagon(b, 'PQD 701256-0').state, 'damaged');
  assert.match(wagon(b, 'PQD 701256-0').damage, /Twistlock/);
  assert.deepEqual(wagon(b, 'PQD 701218-5').seals, ['SL900131', 'SL900132']);
  assert.equal(b.kpis.dispatchedT, 2040);
  const carlos = await login('carlos@docka.dev', { facilityId: STS01 });
  assert.equal((await call(`/rail?facilityId=${STS01}&date=${today}`, { cookie: carlos })).status, 403);
});

test('plataforma: embarque pelo reach stacker, limite de TEU e retirada', async () => {
  let b = await board();
  const q = queueOf(b, 'TRM-4521');
  const forty = q.find((x: any) => x.teu === 2);
  const twenty = q.find((x: any) => x.teu === 1);
  spare = twenty.container;
  const l1 = await post(`${W(b, 'PQD 701241-1')}/containers`, { yardInventoryId: forty.id });
  assert.equal(l1.status, 201, JSON.stringify(l1.body));
  assert.equal(l1.body.state, 'loaded');
  assert.equal(l1.body.teuUsed, 2);
  assert.equal((await post(`${W(b, 'PQD 701241-1')}/containers`, { yardInventoryId: twenty.id })).body.code, 'rail.errors.noTeu');
  assert.equal((await post(`${W(b, 'PQD 701210-2')}/containers`, { yardInventoryId: twenty.id })).body.code, 'rail.errors.wagonState');
  assert.equal((await post(`${W(b, 'HFE 640150-7')}/containers`, { yardInventoryId: twenty.id })).body.code, 'rail.errors.notPlatform');
  const l2 = await post(`${W(b, 'PQD 701233-4')}/containers`, { yardInventoryId: twenty.id });
  assert.equal(l2.body.state, 'loaded');
  assert.equal(l2.body.units.length, 2);
  // retirada: volta para a fila
  const rm = await post(`${W(b, 'PQD 701241-1')}/containers/${l1.body.units[0].loadId}/remove`);
  assert.equal(rm.body.state, 'empty');
  b = await board();
  assert.ok(queueOf(b, 'TRM-4521').some((x: any) => x.id === forty.id));
});

test('avaria e retirada da composição para a oficina', async () => {
  let b = await board();
  const d = await post(`${W(b, 'PQD 701262-7')}/damage`, { damageType: 'Engate trincado', location: 'cabeceira A', severity: 'major' });
  assert.equal(d.body.state, 'damaged', JSON.stringify(d.body));
  assert.equal((await post(`${W(b, 'PQD 701210-2')}/damage`, { damageType: 'Teste' })).body.code, 'rail.errors.wagonState');
  assert.equal((await post(`${W(b, 'PQD 701241-1')}/detach`, { reason: 'Teste' })).body.code, 'rail.errors.detachNotDamaged');
  const dt = await post(`${W(b, 'PQD 701262-7')}/detach`, { reason: 'Engate trincado' });
  assert.equal(dt.body.track, 'L4');
  assert.equal(dt.body.trainId, null);
  assert.equal(dt.body.state, 'damaged');
  // vagão avariado com carga: precisa descarregar antes
  await post(`${W(b, 'PQD 701233-4')}/damage`, { damageType: 'Piso danificado' });
  assert.equal((await post(`${W(b, 'PQD 701233-4')}/detach`, { reason: 'Piso' })).body.code, 'rail.errors.detachLoaded');
  b = await board();
  for (const u of wagon(b, 'PQD 701233-4').units) await post(`${W(b, 'PQD 701233-4')}/containers/${u.loadId}/remove`);
  assert.equal((await post(`${W(b, 'PQD 701233-4')}/detach`, { reason: 'Piso' })).body.track, 'L4');
  assert.equal((await post(`${W(b, 'PQD 701256-0')}/detach`, { reason: 'Twistlock' })).body.track, 'L4');
  b = await board();
  assert.equal(train(b, 'TRM-4521').wagons, 9);
  // reparo de um vagão solto
  assert.equal((await post(`${W(b, 'FHD 512081-9')}/repair`)).body.state, 'empty');
  assert.equal((await post(`${W(b, 'FHD 512081-9')}/repair`)).body.code, 'rail.errors.repairNotDamaged');
});

test('hopper pela bica: sai do silo de expedição, carga parcial e lacre', async () => {
  let b = await board();
  const dry = async () => (await call(`/dry-bulk?facilityId=${STS01}&date=${today}`, { cookie: ana })).body.silos.find((s: any) => s.code === 'SE-01').stock;
  const se1 = await dry();
  const l = await post(`${W(b, 'HFE 640150-7')}/load`, { qty: 50 });
  assert.equal(l.body.state, 'loading', JSON.stringify(l.body));
  assert.equal(l.body.bulkQty, 50);
  assert.equal(await dry(), se1 - 50);
  assert.equal((await post(`${W(b, 'HFE 640150-7')}/load`, { qty: 60 })).body.code, 'rail.errors.overCapacity');
  assert.equal((await post(`${W(b, 'HFE 640150-7')}/seal`, { seals: ['GR3001'] })).body.code, 'rail.errors.sealNotLoaded');
  assert.equal((await post(`${W(b, 'HFE 640150-7')}/finish-loading`)).body.state, 'loaded');
  const bad = await post(`${W(b, 'HFE 640150-7')}/seal`, { seals: ['x'] });
  assert.equal(bad.status, 400);
  const s = await post(`${W(b, 'HFE 640150-7')}/seal`, { seals: ['gr3001', 'GR3002'] });
  assert.equal(s.body.state, 'sealed');
  assert.deepEqual(s.body.seals, ['GR3001', 'GR3002']);
  b = await board();
  const full = await post(`${W(b, 'HFE 640163-9')}/load`, { qty: 100 });
  assert.equal(full.body.state, 'loaded');
});

test('vagão-tanque: descarga pelo braço para o tanque', async () => {
  const b = await board();
  const tq = async () => (await call(`/liquid-bulk?facilityId=${STS01}&date=${today}`, { cookie: ana })).body.tanks.find((t: any) => t.code === 'TQ-05').volume;
  const v0 = await tq();
  const u = await post(`${W(b, 'TCT 820327-8')}/unload`, { qty: 50 });
  assert.equal(u.body.state, 'unloading', JSON.stringify(u.body));
  assert.equal(u.body.bulkQty, 38);
  assert.equal(await tq(), v0 + 50);
  const u2 = await post(`${W(b, 'TCT 820327-8')}/unload`, { qty: 100 });
  assert.equal(u2.body.state, 'unloaded');
  assert.equal(u2.body.bulkQty, 0);
  assert.equal(await tq(), v0 + 88);
  assert.equal((await post(`${W(b, 'TCT 820327-8')}/unload`, { qty: 5 })).body.code, 'rail.errors.wagonState');
  assert.equal((await post(`${W(b, 'PQD 701241-1')}/unload`, { qty: 5 })).body.code, 'rail.errors.notInbound');
  assert.equal((await post(`/rail/trains/${train(b, 'TRM-4533').id}/depart`)).body.code, 'rail.errors.notUnloaded');
});

test('liberação da partida: pendências, permissão, documentos em rascunho e saída', async () => {
  let b = await board();
  const t = train(b, 'TRM-4521');
  const early = await post(`/rail/trains/${t.id}/release`);
  assert.equal(early.body.code, 'rail.errors.pendingWagons');
  // fecha o que falta: plataforma 701241-1, hoppers 640131-0, 640144-2 e 640163-9
  const forty = queueOf(b, 'TRM-4521').find((x: any) => x.teu === 2);
  await post(`${W(b, 'PQD 701241-1')}/containers`, { yardInventoryId: forty.id });
  await post(`${W(b, 'HFE 640144-2')}/finish-loading`);
  for (const [n, s] of [
    ['PQD 701241-1', 'SL910001'],
    ['HFE 640131-0', 'GR3101'],
    ['HFE 640144-2', 'GR3102'],
    ['HFE 640163-9', 'GR3103'],
  ]) {
    const r = await post(`${W(b, n)}/seal`, { seals: [s] });
    assert.equal(r.body.state, 'sealed', `${n}: ${JSON.stringify(r.body)}`);
  }
  b = await board();
  assert.equal(train(b, 'TRM-4521').state, 'ready');
  assert.equal(train(b, 'TRM-4521').ready, true);
  const carlos = await login('carlos@docka.dev', { facilityId: STS01 });
  assert.equal((await call(`/rail/trains/${t.id}/release`, { method: 'POST', cookie: carlos, body: {} })).status, 403);
  assert.equal((await post(`/rail/trains/${t.id}/depart`)).body.code, 'rail.errors.notReleased');
  const rel = await post(`/rail/trains/${t.id}/release`);
  assert.equal(rel.body.state, 'released', JSON.stringify(rel.body));
  assert.deepEqual(rel.body.documents, [{ type: 'MDFE', number: null, status: 'draft' }]);
  assert.equal((await post(`${W(b, 'PQD 701210-2')}/damage`, { damageType: 'Teste' })).body.code, 'rail.errors.wagonState');
  const dep = await post(`/rail/trains/${t.id}/depart`);
  assert.equal(dep.body.state, 'departed');
  b = await board();
  assert.equal(b.tracks[0].wagons.length, 0, 'L1 vazia depois da partida');
  assert.equal(wagon(b, 'HFE 640118-3'), undefined);
});

test('nova composição: cadastro, vagão livre, contêiner programado e chegada', async () => {
  const opts = (await call('/rail/options', { cookie: ana })).body;
  const ferro = opts.operators.find((o: any) => o.label === 'FerroSul');
  const loco = opts.locomotives.find((l: any) => l.label === '9117');
  const bad = await post('/rail/trains', { facilityId: STS01, trainCode: '!', direction: 'outbound', scheduledAt: at('23:00') });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.fields.trainCode, 'rail.errors.trainCode');
  const code = `TRM-${String(Date.now()).slice(-5)}`;
  const c = await post('/rail/trains', {
    facilityId: STS01,
    trainCode: code.toLowerCase(),
    direction: 'outbound',
    scheduledAt: at('23:30'),
    operatorCompanyId: ferro.id,
    originStation: 'Terminal Santos',
    destinationStation: 'Terminal Interior Norte',
    maxGrossT: 1800,
    locomotiveIds: [loco.id],
  });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.equal(c.body.code, code);
  assert.equal(c.body.state, 'planned');
  assert.deepEqual(c.body.locomotives, ['9117']);
  assert.equal((await post('/rail/trains', { facilityId: STS01, trainCode: code, direction: 'outbound', scheduledAt: at('23:45') })).body.fields.trainCode, 'rail.errors.trainCodeTaken');
  let b = await board();
  const add = await post(`/rail/trains/${c.body.id}/wagons`, { wagonId: wagon(b, 'PQD 701274-3').id });
  assert.equal(add.body.state, 'forming', JSON.stringify(add.body));
  assert.equal(add.body.wagons, 1);
  assert.equal((await post(`/rail/trains/${c.body.id}/wagons`, { wagonId: wagon(b, 'PQD 701274-3').id })).body.code, 'rail.errors.wagonInTrain');
  assert.equal((await post(`/rail/trains/${c.body.id}/wagons`, { wagonId: wagon(b, 'PQD 701262-7').id })).body.code, 'rail.errors.wagonUnavailable');
  assert.equal((await post(`/rail/trains/${c.body.id}/plan`, { containerNumber: 'ABCU1234567' })).status, 400);
  const plan = await post(`/rail/trains/${c.body.id}/plan`, { containerNumber: spare });
  assert.equal(plan.status, 201, JSON.stringify(plan.body));
  b = await board();
  assert.equal(queueOf(b, code).length, 1);
  assert.equal((await post(`/rail/trains/${c.body.id}/plan`, { containerNumber: spare })).body.code, 'rail.errors.containerPlanned');
  assert.equal((await post(`/rail/trains/${c.body.id}/arrive`)).body.code, 'rail.errors.notInbound');
  const t40 = train(b, 'TRM-4540');
  assert.equal((await post(`/rail/trains/${t40.id}/arrive`)).body.state, 'arrived');
  assert.equal((await post(`/rail/trains/${t40.id}/arrive`)).body.code, 'rail.errors.alreadyArrived');
  assert.equal((await call('/rail/trains/00000000-0000-0000-0000-000000000000', { cookie: ana })).status, 404);
  assert.equal((await call('/rail/wagons/nope', { cookie: ana })).status, 404);
});
