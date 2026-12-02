/** Armazém: quadro do dia, criação de trabalhos, docas, início, volumes, conclusão (estoque e contêiner), bloqueios. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, login, STS01 } from './helpers';

let ana = '';
const tz = 'America/Sao_Paulo';
const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
const at = (hhmm: string) => {
  // horário local do terminal (UTC−3) → ISO com fuso
  return `${today}T${hhmm}:00-03:00`;
};
const board = async () => (await call(`/warehouse?facilityId=${STS01}&date=${today}`, { cookie: ana })).body;
const options = async () => (await call(`/warehouse/options?facilityId=${STS01}&date=${today}`, { cookie: ana })).body;
const freeDock = (b: any, kind: 'truck' | 'container') => b.docks.find((d: any) => d.kind === kind && d.status === 'available' && !d.runningJobId && !d.reservedJobId);
const post = (path: string, body: unknown = {}) => call(path, { method: 'POST', cookie: ana, body });
let lotId = '';
let qtyIn = 0;

before(async () => {
  ana = await login('ana@docka.dev', { facilityId: STS01 });
});

test('quadro do dia: trabalhos de exemplo, docas, pátio e bloqueios', async () => {
  const r = await call(`/warehouse?facilityId=${STS01}&date=${today}`, { cookie: ana });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const b = r.body;
  assert.equal(b.warehouse, 'Armazém 1 – carga solta e CFS');
  assert.ok(b.kpis.jobs >= 9);
  assert.equal(b.docks.length, 8);
  assert.equal(b.docks.find((d: any) => d.short === 'D5').status, 'maintenance');
  assert.equal(b.yard.rows.length, 3);
  assert.equal(b.yard.rows.flatMap((r: any) => r.slots).length, 24);
  const t1110 = b.jobs.find((j: any) => j.number === 'T-1110');
  assert.equal(t1110.state, 'blocked');
  assert.deepEqual(t1110.blocks.map((x: any) => x.code), ['customs']);
  assert.equal(b.jobs.find((j: any) => j.number === 'T-1108').blocks[0].kind, 'lot');
  const fac = (await call('/warehouse/facilities', { cookie: ana })).body;
  assert.ok(fac.some((f: any) => f.id === STS01));
});

test('entrega: validação, doca certa, início, volumes e conclusão guardam o lote', async () => {
  const o = await options();
  const bad = await post('/warehouse/jobs', { facilityId: STS01, jobType: 'receive', scheduledAt: at('18:00'), qty: 10, vehiclePlate: 'xx' });
  assert.equal(bad.status, 400);
  for (const f of ['lot.description', 'clientCompanyId', 'targetUnitId', 'vehiclePlate']) assert.ok(bad.body.fields[f], `${f}: ${JSON.stringify(bad.body.fields)}`);

  const client = o.clients.find((c: any) => c.label === 'Metalúrgica Litoral');
  const loc = o.locations.find((l: any) => l.code === 'RUA-A-05');
  qtyIn = 12;
  const c = await post('/warehouse/jobs', {
    facilityId: STS01, jobType: 'receive', scheduledAt: at('18:00'), clientCompanyId: client.id, qty: qtyIn, uom: 'vol', vehiclePlate: 'abc-1d23', targetUnitId: loc.id,
    lot: { description: 'Teste e2e · chapas', packaging: 'volumes', customsDocType: 'DUE', customsDocNumber: '26BR000999999' },
  });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const j = c.body;
  assert.match(j.number, /^T-\d{4}$/);
  assert.equal(j.state, 'scheduled');
  assert.equal(j.vehiclePlate, 'ABC1D23');
  assert.equal(j.lotNumber?.startsWith('LOTE-'), true);
  lotId = j.lotId;

  const b = await board();
  const cont = freeDock(b, 'container');
  if (cont) {
    const wrong = await post(`/warehouse/jobs/${j.id}/dock`, { dockId: cont.id });
    assert.equal(wrong.status, 409);
    assert.equal(wrong.body.code, 'warehouse.errors.dockKind.truck');
  }
  const d5 = b.docks.find((d: any) => d.short === 'D5');
  assert.equal((await post(`/warehouse/jobs/${j.id}/dock`, { dockId: d5.id })).body.code, 'warehouse.errors.dockBlocked');
  assert.equal((await post(`/warehouse/jobs/${j.id}/start`)).body.code, 'warehouse.errors.noDock');
  const truck = freeDock(b, 'truck');
  assert.ok(truck, 'há doca de caminhão livre');
  const a = await post(`/warehouse/jobs/${j.id}/dock`, { dockId: truck.id });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal(a.body.dock, truck.short);
  assert.equal((await post(`/warehouse/jobs/${j.id}/progress`, { qty: 2 })).body.code, 'warehouse.errors.notRunning');
  const s = await post(`/warehouse/jobs/${j.id}/start`);
  assert.equal(s.body.state, 'running');
  const p = await post(`/warehouse/jobs/${j.id}/progress`, { qty: 5 });
  assert.equal(p.body.qtyDone, 5);
  assert.equal((await post(`/warehouse/jobs/${j.id}/cancel`, { reason: 'teste' })).body.code, 'warehouse.errors.cannotCancel');
  const f = await post(`/warehouse/jobs/${j.id}/finish`);
  assert.equal(f.body.state, 'done');
  assert.equal(f.body.qtyDone, qtyIn);
  const lot = (await options()).lots.find((l: any) => l.id === lotId);
  assert.equal(lot.onHand, qtyIn, 'lote guardado com a quantidade recebida');
  const after = await board();
  assert.ok(!after.docks.find((d: any) => d.id === truck.id).runningJobId, 'doca liberada');
});

test('retirada: saldo, bloqueio manual e baixa do estoque', async () => {
  const over = await post('/warehouse/jobs', { facilityId: STS01, jobType: 'deliver', scheduledAt: at('18:30'), lotId, qty: qtyIn + 1, vehiclePlate: 'GHN5C45' });
  assert.equal(over.status, 400);
  assert.equal(over.body.fields.qty, 'warehouse.errors.notEnough');
  const c = await post('/warehouse/jobs', { facilityId: STS01, jobType: 'deliver', scheduledAt: at('18:30'), lotId, qty: 4, vehiclePlate: 'GHN5C45' });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const id = c.body.id;
  assert.ok(c.body.areaId, 'origem padrão = posição do lote');
  assert.ok(c.body.client, 'cliente vem do lote');
  const blk = await post(`/warehouse/jobs/${id}/block`, { reason: 'Aguardando pagamento da armazenagem' });
  assert.equal(blk.body.state, 'blocked');
  const truck = freeDock(await board(), 'truck');
  await post(`/warehouse/jobs/${id}/dock`, { dockId: truck.id });
  assert.equal((await post(`/warehouse/jobs/${id}/start`)).body.code, 'warehouse.errors.blocked');
  assert.equal((await post(`/warehouse/jobs/${id}/unblock`)).body.state, 'scheduled');
  await post(`/warehouse/jobs/${id}/start`);
  const f = await post(`/warehouse/jobs/${id}/finish`);
  assert.equal(f.body.state, 'done');
  const lot = (await options()).lots.find((l: any) => l.id === lotId);
  assert.equal(lot.onHand, qtyIn - 4);
});

test('ova e desova com contêiner do pátio do armazém', async () => {
  const o = await options();
  const empty = o.containers.find((c: any) => c.status === 'empty_for_stuffing');
  if (empty) {
    const c = await post('/warehouse/jobs', { facilityId: STS01, jobType: 'stuff', scheduledAt: at('19:00'), lotId, qty: 2, yardInventoryId: empty.id });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    assert.equal(c.body.container, empty.container);
    const b = await board();
    const truck = freeDock(b, 'truck');
    assert.equal((await post(`/warehouse/jobs/${c.body.id}/dock`, { dockId: truck.id })).body.code, 'warehouse.errors.dockKind.container');
    const cont = freeDock(b, 'container');
    assert.ok(cont, 'doca de contêiner livre');
    await post(`/warehouse/jobs/${c.body.id}/dock`, { dockId: cont.id });
    await post(`/warehouse/jobs/${c.body.id}/start`);
    const mid = await board();
    assert.equal(mid.yard.rows.flatMap((r: any) => r.slots).find((s: any) => s.containerId === empty.id).state, 'atDock');
    const f = await post(`/warehouse/jobs/${c.body.id}/finish`);
    assert.equal(f.body.state, 'done');
    const end = await board();
    assert.equal(end.yard.rows.flatMap((r: any) => r.slots).find((s: any) => s.containerId === empty.id).state, 'stuffed');
  }
  // desova: o mesmo contêiner não entra em dois trabalhos; cancelar libera
  const wait = o.containers.filter((c: any) => c.status === 'awaiting_unstuff');
  const b = await board();
  const free = wait.find((c: any) => !b.jobs.some((j: any) => j.container === c.container && j.state !== 'done'));
  assert.ok(free, 'contêiner aguardando desova sem trabalho');
  const loc = o.locations.find((l: any) => l.code === 'RUA-F-12');
  const body = {
    facilityId: STS01, jobType: 'unstuff', scheduledAt: at('20:00'), clientCompanyId: o.clients[0].id, qty: 30, uom: 'vol', yardInventoryId: free.id, targetUnitId: loc.id,
    lot: { description: 'Teste e2e · desova', customsDocType: 'DI', customsDocNumber: '26/0000001-1' },
  };
  const u = await post('/warehouse/jobs', body);
  assert.equal(u.status, 201, JSON.stringify(u.body));
  const dup = await post('/warehouse/jobs', body);
  assert.equal(dup.status, 400);
  assert.equal(dup.body.fields.yardInventoryId, 'warehouse.errors.containerBusy');
  const wrongKind = await post('/warehouse/jobs', { ...body, jobType: 'stuff', lotId, lot: null, clientCompanyId: null });
  assert.equal(wrongKind.body.fields.yardInventoryId, 'warehouse.errors.container.stuff');
  const x = await post(`/warehouse/jobs/${u.body.id}/cancel`, { reason: 'Teste de cancelamento' });
  assert.equal(x.body.state, 'cancelled');
});

test('doca em manutenção e permissões', async () => {
  const b = await board();
  const d = freeDock(b, 'container') ?? freeDock(b, 'truck');
  assert.equal((await post(`/warehouse/docks/${d.id}/status`, { status: 'maintenance' })).status, 400, 'motivo obrigatório');
  assert.equal((await post(`/warehouse/docks/${d.id}/status`, { status: 'maintenance', reason: 'Nivelador travado' })).status, 201);
  assert.equal((await board()).docks.find((x: any) => x.id === d.id).status, 'maintenance');
  await post(`/warehouse/docks/${d.id}/status`, { status: 'available' });
  assert.equal((await board()).docks.find((x: any) => x.id === d.id).status, 'available');
  const running = b.docks.find((x: any) => x.runningJobId);
  if (running) assert.equal((await post(`/warehouse/docks/${running.id}/status`, { status: 'maintenance', reason: 'teste' })).body.code, 'warehouse.errors.dockRunning');

  const carlos = await login('carlos@docka.dev');
  assert.equal((await call(`/warehouse?facilityId=${STS01}&date=${today}`, { cookie: carlos })).status, 403);
  assert.equal((await call('/warehouse/jobs/nope', { cookie: ana })).status, 404);
});
