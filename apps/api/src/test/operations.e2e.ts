/** Pátio de veículos (cegonhas) e granéis líquidos (caminhões-tanque). */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, login, STS01 } from './helpers';

let ana = '';
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const at = (hhmm: string) => `${today}T${hhmm}:00-03:00`;
const post = (path: string, body: unknown = {}) => call(path, { method: 'POST', cookie: ana, body });
const vboard = async () => (await call(`/vehicle-yard?facilityId=${STS01}&date=${today}`, { cookie: ana })).body;
const lboard = async () => (await call(`/liquid-bulk?facilityId=${STS01}&date=${today}`, { cookie: ana })).body;
/** VIN válido e único: 9BWT + 13 caracteres hexadecimais (sem I, O, Q). */
const vin = () => `9BWT${(Date.now().toString(16) + Math.random().toString(16).slice(2)).toUpperCase().slice(0, 13).padEnd(13, 'A')}`;

before(async () => {
  ana = await login('ana@docka.dev', { facilityId: STS01 });
});

test('pátio de veículos: quadro do dia', async () => {
  const r = await call(`/vehicle-yard?facilityId=${STS01}&date=${today}`, { cookie: ana });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const b = r.body;
  assert.equal(b.ramps.length, 8);
  assert.equal(b.ramps.find((x: any) => x.code === 'R6').status, 'maintenance');
  assert.equal(b.lanes.length, 12);
  assert.equal(b.heavy.rows.flatMap((x: any) => x.spots).length, 20);
  const hjt = b.ops.find((o: any) => o.plate === 'HJT5R41');
  if (hjt && hjt.status === 'waiting') {
    assert.equal(hjt.state, 'blocked');
    assert.equal(hjt.blocks[0].code, 'vehicleYard.blocks.customs');
    assert.equal((await post(`/vehicle-yard/ops/${hjt.id}/ramp`, { equipmentId: b.ramps.find((x: any) => x.code === 'R5').id })).body.code, 'operations.errors.blocked');
  }
});

test('cegonha de descarga: chegada, rampa, chassis, avaria e saída', async () => {
  const b = await vboard();
  const lane = b.lanes.find((l: any) => l.code === 'L07');
  const vins = [vin(), vin(), vin()];
  const bad = await post('/vehicle-yard/ops', { facilityId: STS01, direction: 'unload', scheduledAt: at('17:30'), vehiclePlate: 'x', vehicles: [{ vin: 'ABC' }] });
  assert.equal(bad.status, 400);
  assert.ok(bad.body.fields.vehiclePlate && bad.body.fields['vehicles.0.vin'], JSON.stringify(bad.body.fields));
  const noLane = await post('/vehicle-yard/ops', { facilityId: STS01, direction: 'unload', scheduledAt: at('17:30'), vehiclePlate: 'RKT2C18', vehicles: vins.map((v) => ({ vin: v })) });
  assert.equal(noLane.body.fields.laneUnitId, 'validation.required');

  const c = await post('/vehicle-yard/ops', {
    facilityId: STS01, direction: 'unload', scheduledAt: at('17:30'), vehiclePlate: 'RKT2C18', laneUnitId: lane.id, vesselVisitId: '7e000000-0000-0000-0000-000000000002',
    vehicles: vins.map((v, i) => ({ vin: v, model: `Teste ${i + 1}` })),
  });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const id = c.body.id;
  assert.match(c.body.number, /^CG-\d{4}$/);
  assert.equal(c.body.items.length, 3);
  assert.equal(c.body.state, 'scheduled');

  const dup = await post('/vehicle-yard/ops', { facilityId: STS01, direction: 'unload', scheduledAt: at('17:45'), vehiclePlate: 'RKT2C18', laneUnitId: lane.id, vehicles: [{ vin: vins[0] }] });
  assert.equal(dup.body.fields['vehicles.0.vin'], 'vehicleYard.errors.vinBusy', 'o mesmo chassi não entra em duas cegonhas');

  const r5 = b.ramps.find((x: any) => x.code === 'R6');
  assert.equal((await post(`/vehicle-yard/ops/${id}/ramp`, { equipmentId: r5.id })).body.code, 'operations.errors.notArrived');
  assert.equal((await post(`/vehicle-yard/ops/${id}/arrive`)).body.status, 'waiting');
  assert.equal((await post(`/vehicle-yard/ops/${id}/ramp`, { equipmentId: r5.id })).body.code, 'operations.errors.equipmentDown');
  const busy = b.ramps.find((x: any) => x.opId);
  if (busy) assert.equal((await post(`/vehicle-yard/ops/${id}/ramp`, { equipmentId: busy.id })).body.code, 'operations.errors.equipmentBusy');
  const free = (await vboard()).ramps.find((x: any) => x.kind === 'carrier' && x.status === 'available' && !x.opId);
  const a = await post(`/vehicle-yard/ops/${id}/ramp`, { equipmentId: free.id });
  assert.equal(a.body.status, 'running', JSON.stringify(a.body));
  assert.equal(a.body.equipment, free.code);

  const s1 = await post(`/vehicle-yard/ops/${id}/scan`);
  assert.equal(s1.body.items[0].status, 'done');
  const dm = await post(`/vehicle-yard/ops/${id}/damage`, { damageType: 'risco', location: 'porta traseira', severity: 'minor' });
  assert.equal(dm.status, 201, JSON.stringify(dm.body));
  assert.equal(dm.body.items[1].status, 'damaged');
  assert.equal(dm.body.damagedQty, 1);
  await post(`/vehicle-yard/ops/${id}/scan`);
  assert.equal((await post(`/vehicle-yard/ops/${id}/scan`)).body.code, 'vehicleYard.errors.noPending');
  const f = await post(`/vehicle-yard/ops/${id}/finish`);
  assert.equal(f.body.status, 'done');
  assert.equal(f.body.doneQty, 3);

  const s = (await call(`/vehicle-yard/search?q=${vins[1]}`, { cookie: ana })).body;
  assert.equal(s[0].status, 'held');
  assert.equal(s[0].where, 'L12', 'avariado vai para a fila de avarias');
  const ok = (await call(`/vehicle-yard/search?q=${vins[0]}`, { cookie: ana })).body;
  assert.equal(ok[0].where, 'L07');
  const lv = (await call(`/vehicle-yard/lanes/${lane.id}`, { cookie: ana })).body;
  assert.ok(lv.some((v: any) => v.vin === vins[2]));
  const again = await post('/vehicle-yard/ops', { facilityId: STS01, direction: 'unload', scheduledAt: at('18:00'), vehiclePlate: 'RKT2C18', laneUnitId: lane.id, vehicles: [{ vin: vins[0] }] });
  assert.equal(again.body.fields['vehicles.0.vin'], 'vehicleYard.errors.vinInYard');
});

test('cegonha de carga (retirada de importação)', async () => {
  const o = (await call(`/vehicle-yard/options?facilityId=${STS01}`, { cookie: ana })).body;
  const picks = o.importVehicles.filter((v: any) => v.released).slice(0, 2).map((v: any) => v.id);
  assert.equal(picks.length, 2);
  const c = await post('/vehicle-yard/ops', { facilityId: STS01, direction: 'load', scheduledAt: at('18:00'), vehiclePlate: 'QWE3C27', vehicleIds: picks });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const busy = await post('/vehicle-yard/ops', { facilityId: STS01, direction: 'load', scheduledAt: at('18:10'), vehiclePlate: 'QWE3C27', vehicleIds: [picks[0]] });
  assert.equal(busy.body.fields.vehicleIds, 'vehicleYard.errors.vinBusy');
  await post(`/vehicle-yard/ops/${c.body.id}/arrive`);
  const free = (await vboard()).ramps.find((x: any) => x.kind === 'carrier' && x.status === 'available' && !x.opId);
  await post(`/vehicle-yard/ops/${c.body.id}/ramp`, { equipmentId: free.id });
  await post(`/vehicle-yard/ops/${c.body.id}/scan`);
  await post(`/vehicle-yard/ops/${c.body.id}/scan`);
  const f = await post(`/vehicle-yard/ops/${c.body.id}/finish`);
  assert.equal(f.body.doneQty, 2);
  const s = (await call(`/vehicle-yard/search?q=${f.body.items[0].vin}`, { cookie: ana })).body;
  assert.equal(s[0].status, 'on_carrier');
});

test('rampa em manutenção e volta', async () => {
  const b = await vboard();
  const r = b.ramps.find((x: any) => x.kind === 'lowboy' && !x.opId && x.status === 'available');
  assert.equal((await post(`/vehicle-yard/ramps/${r.id}/status`, { status: 'maintenance' })).status, 400);
  assert.equal((await post(`/vehicle-yard/ramps/${r.id}/status`, { status: 'maintenance', reason: 'Prancha hidráulica' })).status, 201);
  assert.equal((await vboard()).ramps.find((x: any) => x.id === r.id).status, 'maintenance');
  await post(`/vehicle-yard/ramps/${r.id}/status`, { status: 'available' });
  const running = b.ramps.find((x: any) => x.opId);
  if (running) assert.equal((await post(`/vehicle-yard/ramps/${running.id}/status`, { status: 'maintenance', reason: 'teste' })).body.code, 'operations.errors.equipmentBusy');
});

test('granéis líquidos: quadro, CIPP vencido e tanques', async () => {
  const r = await call(`/liquid-bulk?facilityId=${STS01}&date=${today}`, { cookie: ana });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const b = r.body;
  assert.equal(b.bays.length, 6);
  assert.equal(b.tanks.length, 8);
  assert.equal(b.bays.find((x: any) => x.name === 'Baia 3').status, 'blocked');
  const nop = b.ops.find((o: any) => o.plate === 'NOP4Q56');
  if (nop && nop.status === 'waiting') {
    assert.equal(nop.state, 'blocked');
    assert.equal(nop.blocks[0].code, 'liquids.blocks.cipp');
  }
  assert.equal(b.tanks.find((t: any) => t.code === 'TQ-08').state, 'cleaning');
});

test('caminhão-tanque: check-list, baia, medição, tanque e pesagem', async () => {
  const opts = (await call('/liquid-bulk/options', { cookie: ana })).body;
  const s500 = opts.products.find((p: any) => p.code === 'DIESEL_S500');
  const bad = await post('/liquid-bulk/ops', { facilityId: STS01, direction: 'load', scheduledAt: at('18:00'), vehiclePlate: 'GHN5C45', trailerPlate: 'x', productId: s500.id, compartments: [] });
  assert.equal(bad.status, 400);
  assert.ok(bad.body.fields.trailerPlate && bad.body.fields.compartments, JSON.stringify(bad.body.fields));
  const c = await post('/liquid-bulk/ops', { facilityId: STS01, direction: 'load', scheduledAt: at('18:00'), vehiclePlate: 'GHN5C45', trailerPlate: 'TQZ1A23', productId: s500.id, compartments: [5, 5], document: 'Ordem teste' });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const id = c.body.id;
  assert.match(c.body.number, /^TK-\d{4}$/);
  assert.equal(c.body.plannedQty, 10);
  await post(`/liquid-bulk/ops/${id}/arrive`);
  const b = await lboard();
  const sk4 = b.bays.find((x: any) => x.skid === 'SK-04');
  const sk2 = b.bays.find((x: any) => x.skid === 'SK-02');
  assert.equal((await post(`/liquid-bulk/ops/${id}/call`, { equipmentId: sk4.skidId })).body.code, 'liquids.errors.checklist');
  const ck = await post(`/liquid-bulk/ops/${id}/checklist`, { ppe: true, extinguishers: true, mopp: true, seals: true, tareKg: 15200 });
  assert.equal(ck.body.tareKg, 15200);
  assert.equal((await post(`/liquid-bulk/ops/${id}/call`, { equipmentId: sk2.skidId })).body.code, 'liquids.errors.wrongProduct');
  const tankBefore = b.tanks.find((t: any) => t.code === 'TQ-06').volume;
  const call1 = await post(`/liquid-bulk/ops/${id}/call`, { equipmentId: sk4.skidId });
  assert.equal(call1.body.status, 'at_bay', JSON.stringify(call1.body));
  assert.equal((await post(`/liquid-bulk/ops/${id}/measure`, { qty: 2 })).body.code, 'operations.errors.notRunning');
  assert.equal((await post(`/liquid-bulk/ops/${id}/start`)).body.status, 'running');
  assert.equal((await post(`/liquid-bulk/ops/${id}/measure`, { qty: 4 })).body.doneQty, 4);
  assert.equal((await post(`/liquid-bulk/ops/${id}/measure`, { qty: 20 })).body.doneQty, 10, 'não passa da capacidade');
  assert.equal((await post(`/liquid-bulk/ops/${id}/finish`)).body.status, 'weighing');
  const after = (await lboard()).tanks.find((t: any) => t.code === 'TQ-06').volume;
  assert.equal(Math.round((tankBefore - after) * 1000) / 1000, 10, 'saiu do tanque');
  const low = await post(`/liquid-bulk/ops/${id}/weigh`, { grossKg: 15000 });
  assert.equal(low.body.fields.grossKg, 'liquids.errors.grossBelowTare');
  const w = await post(`/liquid-bulk/ops/${id}/weigh`, { grossKg: 23700 });
  assert.equal(w.body.status, 'done');
  assert.equal(w.body.grossKg, 23700);
});

test('medição de tanque, skid em manutenção e permissões', async () => {
  const b = await lboard();
  const tq = b.tanks.find((t: any) => t.code === 'TQ-02');
  assert.equal((await post(`/liquid-bulk/tanks/${tq.id}/gauge`, { volumeM3: 99999 })).body.fields.volumeM3, 'liquids.errors.overCapacity');
  await new Promise((r) => setTimeout(r, 5));
  assert.equal((await post(`/liquid-bulk/tanks/${tq.id}/gauge`, { volumeM3: 1300, temperatureC: 26.5, density20c: 0.842 })).status, 201);
  const t2 = (await lboard()).tanks.find((t: any) => t.code === 'TQ-02');
  assert.equal(t2.volume, 1300);
  assert.equal(t2.temperatureC, 26.5);

  const sk = b.bays.find((x: any) => x.skid === 'SK-06');
  if (!sk.opId) {
    assert.equal((await post(`/liquid-bulk/skids/${sk.skidId}/status`, { status: 'maintenance', reason: 'Calibração do medidor' })).status, 201);
    assert.equal((await lboard()).bays.find((x: any) => x.skid === 'SK-06').status, 'maintenance');
    await post(`/liquid-bulk/skids/${sk.skidId}/status`, { status: 'available' });
  }
  const carlos = await login('carlos@docka.dev');
  assert.equal((await call(`/liquid-bulk?facilityId=${STS01}&date=${today}`, { cookie: carlos })).status, 403);
  assert.equal((await call(`/vehicle-yard?facilityId=${STS01}&date=${today}`, { cookie: carlos })).status, 403);
  assert.equal((await call('/liquid-bulk/ops/nope', { cookie: ana })).status, 404);
});
