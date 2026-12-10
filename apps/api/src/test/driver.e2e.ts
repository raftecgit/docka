/**
 * App do motorista: entrada por documento + código, viagens, "a caminho", "Cheguei", chamada do gate,
 * avisos, inscrição de notificações e isolamento (o motorista só vê o que é dele).
 * Usa o motorista de demonstração Rafael Souza (CPF 742.951.368-91). Precisa de DATABASE_ADMIN_URL
 * para devolver as viagens dele ao começo antes de testar.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { call, cookieOf, login, STS01 } from './helpers';

const RAFAEL = 'd0000000-0000-0000-0000-000000000031';
const DOC = '742.951.368-91';
const skip = !process.env.DATABASE_ADMIN_URL && 'defina DATABASE_ADMIN_URL';
let db: Client;
let ana = '';
let driver = '';
let lastSms = '';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** O código chega por SMS: na tela (demonstração) ou lido da caixa de saída, como o terminal veria. */
async function codeFor(document: string): Promise<{ status: number; body: any; code: string | null }> {
  const t0 = Date.now() - 1500;
  const r = await call('/driver/login/code', { method: 'POST', body: { document } });
  if (r.status !== 200 || !r.body.phoneMasked) return { ...r, code: null };
  if (r.body.demoCode) return { ...r, code: r.body.demoCode };
  for (let i = 0; i < 30; i++) {
    const o = await call('/notifications/outbox?q=99744-2026&pageSize=5', { cookie: ana });
    const m = o.body.items.find((x: any) => x.channel === 'sms' && x.status === 'held' && x.id !== lastSms && Date.parse(x.createdAt) >= t0);
    if (m) {
      lastSms = m.id;
      const d = await call(`/notifications/outbox/${m.id}`, { cookie: ana });
      return { ...r, code: /(\d{6})/.exec(d.body.body)![1] };
    }
    await sleep(400);
  }
  throw new Error('SMS do código não chegou à caixa de saída');
}

before(async () => {
  if (skip) return;
  db = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await db.connect();
  await db.query(`DELETE FROM truck_visits WHERE appointment_id IN (SELECT id FROM appointments WHERE driver_id = $1) AND gate_in_at IS NULL`, [RAFAEL]);
  await db.query(`UPDATE appointments SET status = 'confirmed', arrived_at = NULL WHERE driver_id = $1 AND status IN ('en_route', 'arrived')`, [RAFAEL]);
  await db.query(`DELETE FROM auth_tokens WHERE driver_id = $1`, [RAFAEL]);
  ana = await login('ana@docka.dev', { facilityId: STS01 });
  const o = await call('/notifications/outbox?q=99744-2026&pageSize=1', { cookie: ana });
  lastSms = o.body.items[0]?.id ?? '';
});
after(async () => {
  if (db) await db.end();
});

test('motorista: documento desconhecido tem resposta genérica', { skip }, async () => {
  const r = await call('/driver/login/code', { method: 'POST', body: { document: '000.000.000-00' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.phoneMasked, null);
  assert.equal(r.body.demoCode, undefined);
  assert.equal((await call('/driver/login/code', { method: 'POST', body: { document: '<x>' } })).status, 400);
});

test('motorista: código por SMS, código errado e entrada', { skip }, async () => {
  const c = await codeFor(DOC);
  assert.equal(c.status, 200);
  assert.equal(c.body.phoneMasked, '•••• 2026');
  assert.equal(c.body.minutes, 5);
  assert.match(c.code!, /^\d{6}$/);
  const wrong = String((Number(c.code) + 1) % 1e6).padStart(6, '0');
  const bad = await call('/driver/login/verify', { method: 'POST', body: { document: DOC, code: wrong } });
  assert.equal(bad.status, 401);
  assert.equal(bad.body.code, 'driverApp.errors.badCode');
  assert.equal((await call('/driver/login/verify', { method: 'POST', body: { document: DOC, code: '12' } })).status, 400);
  // o CPF pode vir sem pontuação
  const ok = await call('/driver/login/verify', { method: 'POST', body: { document: '74295136891', code: c.code } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.step, 'done');
  driver = cookieOf(ok);
  // código usado não vale de novo
  assert.equal((await call('/driver/login/verify', { method: 'POST', body: { document: DOC, code: c.code } })).status, 401);

  const me = await call('/auth/me', { cookie: driver });
  assert.equal(me.body.role.code, 'driver');
  assert.deepEqual(me.body.permissions, ['driver.app']);
  // o motorista não abre nada do terminal nem do portal
  for (const path of ['/appointments?facilityId=' + STS01, '/portal/drivers', '/users', '/notifications/outbox', '/gate/lanes?facilityId=' + STS01]) {
    assert.equal((await call(path, { cookie: driver })).status, 403, path);
  }
  // e quem não é motorista não usa o app
  assert.equal((await call('/driver', { cookie: ana })).status, 403);
});

test('motorista: 5 erros anulam o código', { skip }, async () => {
  const c = await codeFor(DOC);
  for (let i = 1; i <= 5; i++) {
    const w = String((Number(c.code) + i) % 1e6).padStart(6, '0');
    await call('/driver/login/verify', { method: 'POST', body: { document: DOC, code: w } });
  }
  assert.equal((await call('/driver/login/verify', { method: 'POST', body: { document: DOC, code: c.code } })).status, 401, 'código certo depois do limite');
});

test('motorista: viagens, a caminho, cheguei e chamada do gate', { skip }, async (t) => {
  const h = await call('/driver', { cookie: driver });
  assert.equal(h.status, 200, JSON.stringify(h.body));
  assert.equal(h.body.driver.name, 'Rafael Souza');
  assert.equal(h.body.driver.document, '742.951.368-91');
  assert.deepEqual(h.body.driver.companies, ['Rodolog Sul']);
  assert.ok(h.body.pushKey && h.body.pushKey.length > 40, 'chave pública das notificações');
  // o fluxo precisa de uma viagem que aceite "a caminho" e "cheguei" agora; o seed as cria ao longo do dia,
  // então tarde da noite pode não haver nenhuma (a do fim do dia já passou, a de amanhã ainda não abriu o "cheguei")
  const trip = h.body.trips.find((x: any) => x.canEnRoute && x.canCheckIn);
  if (!trip) {
    t.skip('nenhuma viagem na janela agora: ' + JSON.stringify(h.body.trips.map((x: any) => [x.reference, x.startsAt, x.state])));
    return;
  }
  assert.match(trip.qr, /^DOCKA:[0-9a-f]+$/);
  assert.equal(trip.state, 'scheduled');
  assert.ok(trip.facility.mapsUrl.startsWith('https://www.google.com/maps/'));

  const enr = await call(`/driver/trips/${trip.id}/en-route`, { method: 'POST', cookie: driver });
  assert.equal(enr.status, 200, JSON.stringify(enr.body));
  assert.equal(enr.body.state, 'en_route');
  assert.equal((await call(`/driver/trips/${trip.id}/en-route`, { method: 'POST', cookie: driver })).status, 409);

  // longe do terminal: entra na fila como "app" (sem cerca), guardando só a distância
  const ci = await call(`/driver/trips/${trip.id}/check-in`, { method: 'POST', cookie: driver, body: { lat: -23.55, lon: -46.63, accuracy: 20 } });
  assert.equal(ci.status, 200, JSON.stringify(ci.body));
  assert.equal(ci.body.state, 'waiting');
  assert.ok(ci.body.preGateAt);
  const v = (await db.query(`SELECT arrival_method, checkin_distance_m FROM truck_visits WHERE appointment_id = $1`, [trip.id])).rows[0];
  assert.equal(v.arrival_method, 'app');
  assert.ok(v.checkin_distance_m > 40000, 'São Paulo fica a ~50 km do terminal');
  assert.equal((await call(`/driver/trips/${trip.id}/check-in`, { method: 'POST', cookie: driver, body: {} })).status, 409, 'não entra duas vezes');
  assert.equal((await call(`/driver/trips/${trip.id}/check-in`, { method: 'POST', cookie: driver, body: { lat: 200 } })).status, 400);

  // gate: fila mostra o app, chama pela pista de entrada
  const queue = await call(`/gate/queue?facilityId=${STS01}&stage=in`, { cookie: ana });
  const q = queue.body.find((x: any) => x.appointmentId === trip.id);
  assert.ok(q, 'caminhão na fila do pré-gate');
  assert.equal(q.driverApp, true);
  assert.equal(q.method, 'app');
  const lanes = (await call(`/gate/lanes?facilityId=${STS01}`, { cookie: ana })).body;
  const laneIn = lanes.find((l: any) => l.direction === 'in' && l.status === 'available');
  const laneOut = lanes.find((l: any) => l.direction === 'out');
  assert.equal((await call(`/gate/visits/${q.visitId}/call`, { method: 'POST', cookie: ana, body: { laneId: laneOut.id } })).status, 400, 'só pista de entrada');
  const called = await call(`/gate/visits/${q.visitId}/call`, { method: 'POST', cookie: ana, body: { laneId: laneIn.id } });
  assert.equal(called.status, 201, JSON.stringify(called.body));
  assert.equal(called.body.calledLane, laneIn.name);
  assert.equal((await call(`/gate/visits/${q.visitId}/call`, { method: 'POST', cookie: driver, body: { laneId: laneIn.id } })).status, 403);

  const t2 = (await call('/driver', { cookie: driver })).body.trips.find((t: any) => t.id === trip.id);
  assert.equal(t2.state, 'called');
  assert.equal(t2.calledLane, laneIn.name);

  // o aviso chega na lista do app (e, com celular inscrito, como notificação)
  let inbox: any = null;
  for (let i = 0; i < 30 && !inbox?.items.some((n: any) => n.event === 'go_to_gate'); i++) {
    await sleep(400);
    inbox = (await call('/driver/inbox', { cookie: driver })).body;
  }
  const n = inbox.items.find((x: any) => x.event === 'go_to_gate');
  assert.ok(n, 'aviso de chamada');
  assert.equal(n.subject, 'Pode seguir para o gate');
  assert.ok(n.body.includes(laneIn.name));
  assert.ok(inbox.unread >= 1);
  assert.equal((await call('/driver/inbox/read', { method: 'POST', cookie: driver, body: { all: true } })).status, 204);
  assert.equal((await call('/driver/inbox', { cookie: driver })).body.unread, 0);
});

test('motorista: só as próprias viagens', { skip }, async () => {
  const other = (await db.query(`SELECT id FROM appointments WHERE driver_id <> $1 AND driver_id IS NOT NULL LIMIT 1`, [RAFAEL])).rows[0].id;
  assert.equal((await call(`/driver/trips/${other}/en-route`, { method: 'POST', cookie: driver })).status, 404);
  assert.equal((await call(`/driver/trips/${other}/check-in`, { method: 'POST', cookie: driver, body: {} })).status, 404);
  assert.equal((await call(`/driver/trips/xyz/check-in`, { method: 'POST', cookie: driver, body: {} })).status, 404);
});

test('motorista: inscrição de notificações e idioma', { skip }, async () => {
  const bad = await call('/driver/push', { method: 'POST', cookie: driver, body: { endpoint: 'http://x.test/a', keys: { p256dh: 'x'.repeat(20), auth: 'y'.repeat(12) } } });
  assert.equal(bad.status, 400);
  const sub = { endpoint: `https://push.example.invalid/sub/${Date.now()}`, expirationTime: null, keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } };
  assert.equal((await call('/driver/push', { method: 'POST', cookie: driver, body: sub })).status, 204);
  const rows = await db.query(`SELECT count(*)::int AS n FROM web_push_subscriptions WHERE endpoint = $1`, [sub.endpoint]);
  assert.equal(rows.rows[0].n, 1);
  assert.equal((await call('/driver/push', { method: 'DELETE', cookie: driver, body: { endpoint: sub.endpoint } })).status, 204);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM web_push_subscriptions WHERE endpoint = $1`, [sub.endpoint])).rows[0].n, 0);

  assert.equal((await call('/driver/locale', { method: 'PATCH', cookie: driver, body: { locale: 'es' } })).status, 204);
  const es = await call('/driver', { cookie: driver, lang: 'es' });
  assert.equal(es.body.driver.locale, 'es');
  await call('/driver/locale', { method: 'PATCH', cookie: driver, body: { locale: 'pt-BR' } });
});

test('motorista: limite de códigos pedidos', { skip }, async () => {
  await db.query(`DELETE FROM auth_tokens WHERE driver_id = $1`, [RAFAEL]);
  for (let i = 0; i < 3; i++) assert.equal((await call('/driver/login/code', { method: 'POST', body: { document: DOC } })).status, 200);
  const r = await call('/driver/login/code', { method: 'POST', body: { document: DOC } });
  assert.equal(r.status, 429);
  assert.equal(r.body.code, 'driverApp.errors.tooMany');
  await db.query(`DELETE FROM auth_tokens WHERE driver_id = $1`, [RAFAEL]);
});
