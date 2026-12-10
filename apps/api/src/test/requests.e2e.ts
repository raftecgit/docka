/**
 * Solicitações ao terminal (fase 3):
 *  - quem pode pedir o quê (por tipo de empresa) e quem atende a fila;
 *  - validação dos campos vinda da definição do tipo (obrigatório só quando aparece, contêiner,
 *    CNPJ/CPF, linhas), contêiner no terminal, termo de ciência, anexo obrigatório;
 *  - despachante pedindo em nome do cliente; o cliente vê o pedido;
 *  - fila: pedir correção (com motivo) → solicitante corrige e reenvia → aceitar (com data) → concluir,
 *    com aviso para a empresa a cada passo;
 *  - anexos: envio, download só por quem pode ver.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { API, PDF, call, login, STS01 } from './helpers';

const skip = !process.env.DATABASE_ADMIN_URL && 'defina DATABASE_ADMIN_URL';
let db: Client;
const ck: Record<string, string> = {};
const created: string[] = [];
let atl = '';
let planalto = '';
let yardCtr = '';
let yardCtr2 = '';

async function multipart(path: string, cookie: string, payload: unknown, file?: boolean) {
  const form = new FormData();
  form.append('payload', JSON.stringify(payload));
  if (file) form.append('file', new Blob([PDF], { type: 'application/pdf' }), 'extrato-ce.pdf');
  const res = await fetch(API + path, { method: 'POST', headers: { Cookie: cookie, 'Accept-Language': 'pt-BR' }, body: form });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

before(async () => {
  if (skip) return;
  db = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await db.connect();
  for (const u of ['transportadora', 'despachante', 'exportador', 'importador', 'armador']) ck[u] = await login(`${u}@docka.dev`);
  ck.ana = await login('ana@docka.dev', { facilityId: STS01 });
  atl = (await db.query(`SELECT id FROM companies WHERE cnpj = '40005310000113'`)).rows[0].id;
  planalto = (await db.query(`SELECT id FROM companies WHERE cnpj = '40005606000134'`)).rows[0].id;
  const y = await db.query(
    `SELECT container_number FROM yard_inventory WHERE facility_id = $1 AND departed_at IS NULL AND status = 'import_full'
        AND container_number NOT IN (SELECT unnest(container_numbers) FROM service_requests) ORDER BY container_number LIMIT 2`,
    [STS01],
  );
  [yardCtr, yardCtr2] = y.rows.map((r) => r.container_number);
});

after(async () => {
  if (skip) return;
  await db.query(`DELETE FROM notifications WHERE template_code = 'request_update' AND payload->>'requestId' = ANY($1::text[])`, [created]);
  await db.query(`DELETE FROM service_requests WHERE id = ANY($1::uuid[])`, [created]);
  await db.end();
});

const positioning = (extra: Record<string, unknown> = {}) => ({
  facilityId: STS01,
  type: 'positioning',
  data: { direction: 'import', by: 'container', container: yardCtr, responsibleDoc: '40.005.310/0001-13', reason: 'fumigation', ...extra },
});

test('quem pede o quê e quem atende', { skip }, async () => {
  const opt = async (who: string) => (await call('/requests/options', { cookie: ck[who] })).body;
  assert.deepEqual((await opt('transportadora')).types, ['early_receipt']);
  assert.deepEqual((await opt('armador')).types, ['export_withdrawal', 'transshipment_preaverbacao', 'roll_over']);
  const broker = await opt('despachante');
  assert.ok(broker.types.includes('positioning') && broker.types.includes('mapa_protocol') && !broker.types.includes('transshipment_preaverbacao'));
  assert.ok(broker.clients.some((c: any) => c.id === atl), 'clientes que autorizaram o despachante');
  assert.equal((await opt('importador')).clients.length, 0);

  assert.equal((await call('/requests/queue/list', { cookie: ck.importador })).status, 403);
  assert.equal((await call('/requests/queue/list', { cookie: ck.ana })).status, 200);
  assert.equal((await call('/requests', { method: 'POST', cookie: ck.ana, body: positioning() })).status, 403, 'a equipe não pede, atende');
  const r = await call('/requests', { method: 'POST', cookie: ck.transportadora, body: positioning() });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'requests.errors.notForYou');
});

test('campos conferidos pela definição do tipo', { skip }, async () => {
  let r = await call('/requests', { method: 'POST', cookie: ck.despachante, body: positioning({ reason: '', container: 'XX1', responsibleDoc: '11111111111111' }) });
  assert.equal(r.status, 400);
  assert.equal(r.body.fields['data.reason'], 'validation.required');
  assert.equal(r.body.fields['data.container'], 'validation.container');
  assert.equal(r.body.fields['data.responsibleDoc'], 'validation.cnpj');
  assert.equal(r.body.fields['data.bl'], undefined, 'campo escondido não é cobrado');
  // por BL: o BL passa a ser obrigatório e o contêiner some
  r = await call('/requests', { method: 'POST', cookie: ck.despachante, body: positioning({ by: 'bl', container: 'XX1' }) });
  assert.equal(r.body.fields['data.bl'], 'validation.required');
  assert.equal(r.body.fields['data.container'], undefined);
  // contêiner que não está no terminal
  r = await call('/requests', { method: 'POST', cookie: ck.despachante, body: positioning({ container: 'ZZZU0000000' }) });
  assert.equal(r.body.fields['data.container'], 'requests.errors.notInYard');
  // cliente que não autorizou o despachante
  r = await call('/requests', { method: 'POST', cookie: ck.despachante, body: { ...positioning(), clientCompanyId: planalto } });
  assert.equal(r.body.fields.clientCompanyId, 'requests.errors.notYourClient');
  // termo de ciência
  r = await call('/requests', {
    method: 'POST', cookie: ck.importador,
    body: { facilityId: STS01, type: 'unstuffing_warehouse', data: { by: 'container', container: yardCtr2, unstuffType: 'total', entryDate: '2026-12-01' } },
  });
  assert.equal(r.body.fields.termAccepted, 'requests.errors.term');
  // linhas: contêiner de cada linha
  r = await call('/requests', {
    method: 'POST', cookie: ck.exportador,
    body: { facilityId: STS01, type: 'export_transfer', data: { transferType: 'ship_to_ship', booking: 'BK1', billingDoc: '40005606000134', billingName: 'X', units: [{ container: 'ABC', oldBooking: '' }] } },
  });
  assert.equal(r.body.fields['data.units.0.container'], 'validation.container');
  assert.equal(r.body.fields['data.units.0.oldBooking'], 'validation.required');
  // recebimento antecipado no passado
  const vv = (await db.query(`SELECT id FROM vessel_visits LIMIT 1`)).rows[0].id;
  r = await call('/requests', {
    method: 'POST', cookie: ck.transportadora,
    body: { facilityId: STS01, type: 'early_receipt', termAccepted: true, data: { booking: 'BK1', isoCode: '22G1', container: 'MSKU7654328', vesselVisitId: vv, intendedAt: '2020-01-01T10:00:00Z' } },
  });
  assert.equal(r.body.fields['data.intendedAt'], 'requests.errors.past');
});

test('fila: correção, reenvio, aceite com data e conclusão, avisando quem pediu', { skip }, async () => {
  const r = await call('/requests', { method: 'POST', cookie: ck.despachante, body: { ...positioning(), clientCompanyId: atl, notes: 'Vistoria do MAPA' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  created.push(r.body.id);
  const id = r.body.id;
  assert.match(r.body.number, /^SR-\d{6}$/);
  assert.equal(r.body.status, 'submitted');
  assert.equal(r.body.client.id, atl);
  assert.equal(r.body.key, yardCtr);
  assert.deepEqual(r.body.events.map((e: any) => e.action), ['created']);
  const dup = await call('/requests', { method: 'POST', cookie: ck.despachante, body: positioning() });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.code, 'requests.errors.duplicate');

  // o cliente vê; outra empresa não
  assert.ok((await call(`/requests?status=all&q=${r.body.number}`, { cookie: ck.importador })).body.items.some((x: any) => x.id === id));
  assert.equal((await call(`/requests/${id}`, { cookie: ck.exportador })).status, 404);

  // pedir correção exige motivo
  let d = await call(`/requests/queue/${id}/decide`, { method: 'POST', cookie: ck.ana, body: { action: 'ask_info' } });
  assert.equal(d.status, 400);
  assert.equal(d.body.fields.notes, 'requests.errors.reasonRequired');
  d = await call(`/requests/queue/${id}/decide`, { method: 'POST', cookie: ck.ana, body: { action: 'ask_info', notes: 'O motivo é agricultura, não fumigação.' } });
  assert.equal(d.body.status, 'needs_info');
  const n = await db.query(
    `SELECT n.payload FROM notifications n JOIN users u ON u.id = n.user_id WHERE n.template_code = 'request_update' AND n.payload->>'requestId' = $1 AND u.email = 'despachante@docka.dev'`,
    [id],
  );
  assert.equal(n.rowCount, 1, 'aviso para a empresa que pediu');
  assert.equal(n.rows[0].payload.situacao, 'Correção pedida');
  assert.equal(n.rows[0].payload.tipo, 'Posicionamento de contêiner');

  // mudar dados só com correção pedida; corrigir e reenviar volta para a fila
  const fixed = { ...positioning().data, reason: 'agriculture' };
  const rep = await call(`/requests/${id}/reply`, { method: 'POST', cookie: ck.despachante, body: { notes: 'Corrigido.', data: fixed } });
  assert.equal(rep.status, 201, JSON.stringify(rep.body));
  assert.equal(rep.body.status, 'submitted');
  assert.equal(rep.body.data.reason, 'agriculture');
  assert.equal((await call(`/requests/${id}/reply`, { method: 'POST', cookie: ck.despachante, body: { notes: 'x', data: fixed } })).status, 409);

  // aceitar posicionamento pede data
  d = await call(`/requests/queue/${id}/decide`, { method: 'POST', cookie: ck.ana, body: { action: 'accept' } });
  assert.equal(d.body.fields.scheduledFor, 'requests.errors.dateRequired');
  const when = new Date(Date.now() + 86400000).toISOString();
  d = await call(`/requests/queue/${id}/decide`, { method: 'POST', cookie: ck.ana, body: { action: 'accept', scheduledFor: when, notes: 'Quadra B, 09h.' } });
  assert.equal(d.body.status, 'accepted');
  assert.equal(d.body.scheduledFor, when);
  assert.equal(d.body.lastNotes, 'Quadra B, 09h.');
  // aceita: quem pediu já não cancela
  assert.equal((await call(`/requests/${id}/cancel`, { method: 'POST', cookie: ck.despachante, body: {} })).status, 409);
  d = await call(`/requests/queue/${id}/decide`, { method: 'POST', cookie: ck.ana, body: { action: 'done' } });
  assert.equal(d.body.status, 'done');
  assert.deepEqual(d.body.events.map((e: any) => e.action), ['created', 'ask_info', 'reply', 'accept', 'done']);
  assert.deepEqual(d.body.events.map((e: any) => e.byTerminal), [false, true, false, true, true]);
  assert.equal((await call(`/requests/queue/${id}/decide`, { method: 'POST', cookie: ck.ana, body: { action: 'refuse', notes: 'x' } })).status, 409);
  const sent = await db.query(`SELECT count(*)::int AS n FROM notifications WHERE template_code = 'request_update' AND payload->>'requestId' = $1`, [id]);
  assert.equal(sent.rows[0].n % 3, 0, 'um aviso por passo do terminal para cada usuário da empresa');
});

test('anexo obrigatório, envio e download só para quem vê', { skip }, async () => {
  const body = {
    facilityId: STS01, type: 'redestination',
    data: { mode: 'upload', berth: 'Armazém 12', captureReason: 'import', storageFacility: 'Recinto Alfa', containerQty: 2 },
  };
  let r = await multipart('/requests', ck.importador, body);
  assert.equal(r.status, 400);
  assert.equal(r.body.fields.file, 'requests.errors.fileRequired');
  r = await multipart('/requests', ck.importador, body, true);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  created.push(r.body.id);
  assert.equal(r.body.files.length, 1);
  assert.equal(r.body.files[0].fileName, 'extrato-ce.pdf');
  const f = await fetch(`${API}/requests/${r.body.id}/files/${r.body.files[0].id}`, { headers: { Cookie: ck.importador } });
  assert.equal(f.status, 200);
  assert.equal(f.headers.get('content-type'), 'application/pdf');
  assert.equal((await fetch(`${API}/requests/${r.body.id}/files/${r.body.files[0].id}`, { headers: { Cookie: ck.exportador } })).status, 404);
  assert.equal((await fetch(`${API}/requests/queue/${r.body.id}/files/${r.body.files[0].id}`, { headers: { Cookie: ck.ana } })).status, 200);
  // "preenchendo os dados" não pede anexo, mas pede CE master e importador
  const form = await call('/requests', { method: 'POST', cookie: ck.importador, body: { ...body, data: { ...body.data, mode: 'form' } } });
  assert.equal(form.body.fields['data.ceMaster'], 'validation.required');
  assert.equal(form.body.fields.file, undefined);
  // o solicitante cancela enquanto aguarda
  const c = await call(`/requests/${r.body.id}/cancel`, { method: 'POST', cookie: ck.importador, body: { notes: 'Enviado por engano' } });
  assert.equal(c.body.status, 'cancelled');
});

test('lista da fila em ordem de chegada, com contagem por tipo', { skip }, async () => {
  const q = (await call('/requests/queue/list?status=open', { cookie: ck.ana })).body;
  assert.ok(q.items.length >= 1);
  assert.ok(q.waiting.positioning >= 1, JSON.stringify(q.waiting));
  const order = q.items.map((x: any) => x.status);
  assert.deepEqual([...order].sort((a: string, b: string) => ['submitted', 'needs_info', 'accepted'].indexOf(a) - ['submitted', 'needs_info', 'accepted'].indexOf(b)), order);
});
