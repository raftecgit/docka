/**
 * Ro-Ro R6 — gate da cegonha:
 *  - o agendamento do SAV (Veículos – carga/descarga) leva a lista de VINs; cada VIN é conferido (fluxo, situação, bloqueio, outro agendamento);
 *  - na mesa da cegonha cada VIN é conferido (OK / avaria / recusado), o motorista assina o handover e as chaves saem num recibo;
 *  - a saída no gate fica presa até o handover; na saída os veículos viram "entregue"; Transit Pass e termo em PDF.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { vinCheckDigit } from '@docka/shared';
import { API, call, login, T1 } from './helpers';

const skip = !process.env.DATABASE_ADMIN_URL && 'defina DATABASE_ADMIN_URL';
const F = 'f1111111-0000-0000-0000-000000000003';
const TZ = 'America/Sao_Paulo';
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });
const DRIVER = 'd0000000-0000-0000-0000-000000000022';
const TRUCK = 'e0000000-0000-0000-0000-000000000021';
let db: Client;
const ck: Record<string, string> = {};
const id: Record<number, string> = {};
const ops: Record<string, string> = {};
let rodolog = '';
let laneIn = '';
let laneOut = '';
const vin = (n: number) => {
  const raw = `LGXC6E000SP${600000 + n}`;
  return raw.slice(0, 8) + vinCheckDigit(raw) + raw.slice(9);
};
const post = (who: string, path: string, body: unknown) => call(path, { method: 'POST', cookie: ck[who], body });
const get = (who: string, path: string) => call(path, { cookie: ck[who] });

async function purge() {
  const ids = `SELECT id FROM cargo_vehicles WHERE vin LIKE 'LGXC6E%'`;
  const appts = `SELECT DISTINCT appointment_id FROM carrier_load_items WHERE cargo_vehicle_id IN (${ids})`;
  await db.query(`DELETE FROM roro_handovers WHERE appointment_id IN (${appts})`);
  await db.query(`UPDATE truck_visits SET status = 'completed', gate_out_at = coalesce(gate_out_at, now()) WHERE appointment_id IN (${appts}) AND status IN ('pre_gate','in_yard','troubled')`);
  await db.query(`UPDATE appointments SET status = 'cancelled', cancel_reason = 'e2e' WHERE id IN (${appts}) AND status NOT IN ('completed','cancelled','no_show')`);
  await db.query(`DELETE FROM carrier_load_items WHERE cargo_vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM roro_key_receipt_items WHERE vehicle_id IN (${ids})`);
  await db.query(`SET app.allow_purge = 'on'`);
  await db.query(`DELETE FROM vehicle_events WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM vehicle_holds WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM cargo_vehicles WHERE vin LIKE 'LGXC6E%'`);
  await db.query(`RESET app.allow_purge`);
}

before(async () => {
  if (skip) return;
  db = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await db.connect();
  await purge();
  ck.sup = await login('roro@docka.dev');
  ck.clerk = await login('conferente@docka.dev');
  ck.carrier = await login('cegonha@docka.dev');
  for (const o of (await get('sup', '/catalog-options/operation_types')).body) ops[o.label.match(/\((\w+)\)$/)[1]] = o.id;
  rodolog = (await db.query(`SELECT id FROM companies WHERE cnpj = '45120378000167'`)).rows[0].id;
  laneIn = (await db.query(`SELECT id FROM facility_areas WHERE facility_id = $1 AND area_type = 'gate_in' ORDER BY code LIMIT 1`, [F])).rows[0].id;
  laneOut = (await db.query(`SELECT id FROM facility_areas WHERE facility_id = $1 AND area_type = 'gate_out' ORDER BY code LIMIT 1`, [F])).rows[0].id;
  // 1–3 importação no pátio (3 com bloqueio), 4 exportação avisada, 5 importação ainda avisada
  for (const n of [1, 2, 3, 4, 5]) {
    const r = await post('sup', '/roro/vehicles', { facilityId: F, vin: vin(n), unitType: 'car', flow: n === 4 ? 'export' : 'import', make: 'BYD', model: 'Dolphin', pod: n === 4 ? 'BEZEE' : 'BRSSZ' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    id[n] = r.body.id;
  }
  await db.query(`UPDATE cargo_vehicles SET status = 'in_yard', customs_released = true, arrived_at = now() WHERE id = ANY ($1)`, [[id[1], id[2], id[3]]]);
  await db.query(`INSERT INTO vehicle_holds (tenant_id, vehicle_id, hold_type, reason, source) VALUES ($1, $2, 'police', 'Ofício 12/2026', 'web')`, [T1, id[3]]);
  // chave do 1 guardada num claviculário livre
  const box = (await db.query(`SELECT b.id, (SELECT coalesce(max(key_slot), 0) + 1 FROM cargo_vehicles WHERE key_box_id = b.id) s FROM roro_key_boxes b WHERE facility_id = $1 ORDER BY code DESC LIMIT 1`, [F])).rows[0];
  await db.query(`UPDATE cargo_vehicles SET key_box_id = $2, key_slot = $3 WHERE id = $1`, [id[1], box.id, box.s]);
});
after(async () => {
  if (skip) return;
  await purge();
  await db.end();
});

async function slotNow(op: string) {
  const av = (await get('sup', `/appointments/availability?facilityId=${F}&operationTypeId=${ops[op]}&date=${today()}&companyId=${rodolog}&priority=true`)).body as any[];
  const now = Date.now();
  return av.find((s) => Date.parse(s.startsAt) <= now + 30 * 60000 && Date.parse(s.endsAt) > now && !s.reason) ?? null;
}
const draft = (op: string, slotId: string | null, vins: string[]) => ({
  facilityId: F, operationTypeId: ops[op], companyId: rodolog, driverId: DRIVER, vehicleId: TRUCK, slotId, isPriority: true, items: [{}], vins,
});

test('agendamento com VINs: conferência de cada VIN', { skip }, async () => {
  const opts = (await get('sup', `/appointments/options?facilityId=${F}`)).body;
  assert.ok(opts.roro?.maxVins >= 2, JSON.stringify(opts.roro));
  const keys = (b: any) => (b.checks ?? b.details ?? []).filter((c: any) => c.level === 'error').map((c: any) => c.key).sort();
  // bloqueado, fluxo errado, ainda não chegou, inexistente
  const bad = await post('sup', '/appointments/check', draft('VEHICLE_OUT', null, [vin(1), vin(3), vin(4), vin(5), 'ZZZ999']));
  assert.equal(bad.status, 201, JSON.stringify(bad.body));
  assert.deepEqual(
    keys(bad.body).filter((k: string) => k.startsWith('roro.')),
    ['roro.vinHeld', 'roro.vinNotFound', 'roro.vinNotImport', 'roro.vinNotInYard'],
  );
  assert.ok(bad.body.checks.some((c: any) => c.key === 'roro.vinsOk' && c.values.n === 1));
  // repetido e VIN em operação que não é de veículos
  const twice = await post('sup', '/appointments/check', draft('VEHICLE_OUT', null, [vin(1), vin(1).slice(-6)]));
  assert.equal(twice.status, 400);
  assert.equal(twice.body.fields.vins, 'appointments.errors.vinTwice');
  // entrega de exportação: o 4 entra
  const inn = await post('sup', '/appointments/check', draft('VEHICLE_IN', null, [vin(4)]));
  assert.deepEqual(keys(inn.body).filter((k: string) => k.startsWith('roro.')), []);
  // a transportadora agenda também (só para ela)
  const c = await call('/appointments/check', { method: 'POST', cookie: ck.carrier, body: draft('VEHICLE_OUT', null, [vin(1), vin(2)]) });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.deepEqual(keys(c.body).filter((k: string) => k.startsWith('roro.')), []);
});

test('cegonha de retirada: gate, conferência, handover, Transit Pass e saída', { skip }, async (t) => {
  const slot = await slotNow('VEHICLE_OUT');
  if (!slot) return t.skip('sem janela agora');
  const r = await post('sup', '/appointments', draft('VEHICLE_OUT', slot.slotId, [vin(1), vin(2).slice(-8)]));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const a = r.body;
  assert.deepEqual(a.roro.vehicles.map((v: any) => v.vin).sort(), [vin(1), vin(2)].sort());
  assert.equal(a.items[0].description, '2 veículos Ro-Ro');
  // o mesmo VIN não entra em outro agendamento
  const dup = await post('sup', '/appointments/check', draft('VEHICLE_OUT', null, [vin(2)]));
  assert.ok(dup.body.checks.some((c: any) => c.key === 'roro.vinBooked' && c.values.ref === a.reference));

  // ainda fora do terminal: a mesa não confere
  const list = (await get('clerk', `/roro/carriers?facilityId=${F}&date=${today()}`)).body;
  const row = list.find((x: any) => x.id === a.id);
  assert.equal(row.direction, 'out');
  assert.equal(row.vins, 2);
  let v = (await get('clerk', `/roro/carriers/${a.id}`)).body;
  assert.equal(v.canCheck, false);
  const early = await post('clerk', `/roro/carriers/${a.id}/items/${v.items[0].itemId}/check`, { result: 'ok' });
  assert.equal(early.status, 409);
  assert.equal(early.body.code, 'roro.carrier.errors.notInside');

  // gate de entrada
  const visit = (await post('clerk', '/gate/identify', { facilityId: F, code: a.reference })).body;
  assert.ok(visit.visitId, JSON.stringify(visit));
  const gin = await post('clerk', `/gate/visits/${visit.visitId}/gate-in`, { laneId: laneIn });
  assert.equal(gin.status, 201, JSON.stringify(gin.body));
  // a saída fica presa: nada conferido e sem handover
  const stuck = await post('clerk', `/gate/visits/${visit.visitId}/gate-out`, { laneId: laneOut });
  assert.equal(stuck.status, 409, JSON.stringify(stuck.body));
  assert.ok(stuck.body.details.some((c: any) => c.key === 'gate.roro.pending' && c.values.n === 2));
  assert.ok(stuck.body.details.some((c: any) => c.key === 'gate.roro.noHandover'));

  v = (await get('clerk', `/roro/carriers/${a.id}`)).body;
  assert.equal(v.canCheck, true);
  const it1 = v.items.find((i: any) => i.vin === vin(1));
  const it2 = v.items.find((i: any) => i.vin === vin(2));
  // avaria sem descrição não vale
  const noNote = await post('clerk', `/roro/carriers/${a.id}/items/${it2.itemId}/check`, { result: 'damage' });
  assert.equal(noNote.status, 400);
  assert.equal(noNote.body.fields.note, 'roro.carrier.errors.noteRequired');
  assert.equal((await post('clerk', `/roro/carriers/${a.id}/items/${it1.itemId}/check`, { result: 'ok' })).status, 201);
  const d = await post('clerk', `/roro/carriers/${a.id}/items/${it2.itemId}/check`, { result: 'damage', note: 'Risco no para-choque traseiro' });
  assert.equal(d.status, 201, JSON.stringify(d.body));
  assert.equal((await post('clerk', `/roro/carriers/${a.id}/items/${it1.itemId}/check`, { result: 'ok' })).body.code, 'roro.carrier.errors.checked');
  v = d.body;
  assert.equal(v.canHandover, true);
  assert.ok(v.items.every((i: any) => i.vehicleStatus === 'on_carrier'));

  // Transit Pass só depois do handover
  assert.equal((await get('clerk', `/roro/carriers/${a.id}/transit-pass`)).body.code, 'roro.carrier.errors.noHandover');

  // handover com a assinatura (imagem) do motorista
  const sig = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64');
  const form = new FormData();
  form.append('signerName', 'Renato Alves');
  form.append('signerDoc', '123.456.789-09');
  form.append('file', new Blob([sig], { type: 'image/jpeg' }), 'assinatura.jpg');
  const ho = await fetch(`${API}/roro/carriers/${a.id}/handover`, { method: 'POST', headers: { Cookie: ck.clerk, 'Accept-Language': 'pt-BR' }, body: form });
  const hb = await ho.json();
  assert.equal(ho.status, 201, JSON.stringify(hb));
  assert.equal(hb.handoverSigner, 'Renato Alves');
  assert.ok(hb.keyReceipt?.number, 'as chaves saem num recibo para a transportadora');
  const kr = (await db.query(`SELECT r.party_kind, array_agg(i.vehicle_id) v FROM roro_key_receipts r JOIN roro_key_receipt_items i ON i.receipt_id = r.id WHERE r.id = $1 GROUP BY 1`, [hb.keyReceipt.id])).rows[0];
  assert.equal(kr.party_kind, 'carrier');
  assert.deepEqual(kr.v.sort(), [id[1], id[2]].sort());
  const k1 = (await db.query(`SELECT key_holder, key_holder_kind, key_box_id FROM cargo_vehicles WHERE id = $1`, [id[1]])).rows[0];
  assert.deepEqual([k1.key_holder, k1.key_holder_kind, k1.key_box_id], ['Renato Alves', 'carrier', null], 'a chave saiu do claviculário');
  assert.equal((await post('clerk', `/roro/carriers/${a.id}/items/${it1.itemId}/check`, { result: 'ok' })).status, 409);

  const tp = (await get('clerk', `/roro/carriers/${a.id}/transit-pass`)).body;
  assert.equal(tp.vehicles.length, 2);
  assert.ok(tp.vehicles.every((x: any) => x.qr === `DOCKA-TP:${a.reference}:${x.vin}`));
  const pdf = await fetch(`${API}/roro/carriers/${a.id}/handover.pdf`, { headers: { Cookie: ck.clerk } });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.ok((await pdf.arrayBuffer()).byteLength > 1500);

  // saída: os dois viram "entregue"
  const out = await post('clerk', `/gate/visits/${visit.visitId}/gate-out`, { laneId: laneOut });
  assert.equal(out.status, 201, JSON.stringify(out.body));
  const st = (await db.query(`SELECT id, status, departed_at IS NOT NULL dep FROM cargo_vehicles WHERE id = ANY ($1) ORDER BY vin`, [[id[1], id[2]]])).rows;
  assert.deepEqual(st.map((x) => [x.status, x.dep]), [['delivered', true], ['delivered', true]]);
  const ev = (await get('clerk', `/roro/vehicles/${id[2]}`)).body.events.map((e: any) => e.type);
  for (const k of ['on_carrier', 'inspected', 'delivered']) assert.ok(ev.includes(k), `${k} em ${ev}`);
  const detail = (await get('sup', `/appointments/${a.id}`)).body;
  assert.ok(detail.roro.handoverAt);
  assert.deepEqual(detail.roro.vehicles.map((x: any) => x.itemStatus).sort(), ['damaged', 'done']);
});

test('cegonha de entrega: recebe no pátio, avaria vira bloqueio, recusado não entra', { skip }, async (t) => {
  const slot = await slotNow('VEHICLE_IN');
  if (!slot) return t.skip('sem janela agora');
  await db.query(`UPDATE cargo_vehicles SET flow = 'export', pod_unlocode = 'BEZEE' WHERE id = $1`, [id[5]]);
  const r = await post('carrier', '/appointments', draft('VEHICLE_IN', slot.slotId, [vin(4), vin(5)]));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const a = r.body;
  const visit = (await post('clerk', '/gate/identify', { facilityId: F, code: a.reference })).body;
  assert.equal((await post('clerk', `/gate/visits/${visit.visitId}/gate-in`, { laneId: laneIn })).status, 201);
  let v = (await get('clerk', `/roro/carriers/${a.id}`)).body;
  const i4 = v.items.find((i: any) => i.vin === vin(4));
  const i5 = v.items.find((i: any) => i.vin === vin(5));
  assert.equal((await post('clerk', `/roro/carriers/${a.id}/items/${i4.itemId}/check`, { result: 'damage', note: 'Retrovisor quebrado' })).status, 201);
  v = (await post('clerk', `/roro/carriers/${a.id}/items/${i5.itemId}/check`, { result: 'refused', note: 'Sem nota fiscal' })).body;
  assert.equal(v.items.find((i: any) => i.vin === vin(4)).vehicleStatus, 'in_yard');
  assert.equal(v.items.find((i: any) => i.vin === vin(5)).vehicleStatus, 'expected');
  const holds = (await db.query(`SELECT hold_type FROM vehicle_holds WHERE vehicle_id = $1 AND released_at IS NULL`, [id[4]])).rows.map((h) => h.hold_type);
  assert.deepEqual(holds, ['damage']);
  // sem handover não sai; entrega não tem Transit Pass
  const stuck = await post('clerk', `/gate/visits/${visit.visitId}/gate-out`, { laneId: laneOut });
  assert.equal(stuck.status, 409);
  assert.ok(stuck.body.details.some((c: any) => c.key === 'gate.roro.noHandover'));
  const form = new FormData();
  form.append('signerName', 'Renato Alves');
  form.append('file', new Blob([Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2Q==', 'base64')], { type: 'image/jpeg' }), 'a.jpg');
  const ho = await fetch(`${API}/roro/carriers/${a.id}/handover`, { method: 'POST', headers: { Cookie: ck.clerk }, body: form });
  assert.equal(ho.status, 201, await ho.clone().text());
  assert.equal((await ho.json()).keyReceipt, null);
  assert.equal((await get('clerk', `/roro/carriers/${a.id}/transit-pass`)).body.code, 'roro.carrier.errors.passOut');
  assert.equal((await post('clerk', `/gate/visits/${visit.visitId}/gate-out`, { laneId: laneOut })).status, 201);
  assert.equal((await db.query(`SELECT status FROM cargo_vehicles WHERE id = $1`, [id[4]])).rows[0].status, 'in_yard', 'entrega fica no pátio');
});
