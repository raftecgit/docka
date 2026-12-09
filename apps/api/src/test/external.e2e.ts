/**
 * Portal externo (fase 0 e 1): cada perfil vê só o que lhe cabe.
 *  - importador: só a carga dele; nada de ocupação, agendamentos do recinto ou documentos do terminal;
 *  - despachante: documentos em que consta e os dos clientes que o autorizaram (vínculo vivo);
 *  - vínculo revogado ou vencido não dá acesso; autorizar e revogar pelo portal;
 *  - Receita: tudo do recinto; transportadora não entra no portal externo;
 *  - documentos aduaneiros (equipe): cadastrar, etapas em ordem, sem data futura.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { call, login, STS01 } from './helpers';

const skip = !process.env.DATABASE_ADMIN_URL && 'defina DATABASE_ADMIN_URL';
let db: Client;
const ck: Record<string, string> = {};
let ids: Record<string, string> = {};

before(async () => {
  if (skip) return;
  db = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await db.connect();
  for (const u of ['importador', 'despachante', 'receita', 'armador', 'exportador', 'transportadora']) ck[u] = await login(`${u}@docka.dev`);
  ck.ana = await login('ana@docka.dev', { facilityId: STS01 });
  const r = await db.query(`SELECT cnpj, id FROM companies WHERE cnpj IN ('40005310000113','40005347000141','40005384000150','40005458000158','61203478000103','61203517000172')`);
  ids = Object.fromEntries(r.rows.map((x) => [x.cnpj, x.id]));
});

after(async () => {
  if (skip) return;
  await db.query(`DELETE FROM company_links WHERE notes = 'teste-e2e'`);
  await db.query(`DELETE FROM customs_documents WHERE number LIKE 'TESTE-E2E%'`);
  await db.end();
});

const q = (who: string, key: string, params = '') => call(`/external/queries/${key}?pageSize=5000${params}`, { cookie: ck[who] });

test('importador vê só a própria carga', { skip }, async () => {
  const me = await call('/external/me', { cookie: ck.importador });
  assert.equal(me.body.profile, 'cargo_owner');
  assert.ok(!me.body.screens.includes('occupancy') && !me.body.screens.includes('appointments'));
  const stock = await q('importador', 'stock');
  assert.equal(stock.status, 200);
  assert.ok(stock.body.total > 0);
  assert.ok(stock.body.rows.every((r: any) => r.clientCnpj === '40005310000113'), 'só Importadora Atlântica');
  const cargo = await q('importador', 'cargo');
  assert.ok(cargo.body.rows.every((r: any) => r.clientCnpj === '40005310000113'));
  // o mesmo contêiner de outro dono não abre
  const other = (await db.query(`SELECT u.container_number FROM customs_document_units u JOIN customs_documents d ON d.id = u.document_id
                                   WHERE d.consignee_company_id <> $1 AND d.direction = 'import' AND u.container_number IS NOT NULL
                                     AND NOT EXISTS (SELECT 1 FROM customs_document_units u2 JOIN customs_documents d2 ON d2.id = u2.document_id
                                                      WHERE u2.container_number = u.container_number AND d2.consignee_company_id = $1) LIMIT 1`, [ids['40005310000113']])).rows[0];
  assert.equal((await call(`/external/containers/${other.container_number}`, { cookie: ck.importador })).status, 404);
  for (const [path, code] of [['/external/queries/appointments', 403], ['/external/occupancy', 403], ['/customs-docs', 403]] as const) {
    assert.equal((await call(path, { cookie: ck.importador })).status, code, path);
  }
});

test('exportador vê os próprios contêineres de exportação pelo booking', { skip }, async () => {
  const r = await q('exportador', 'stock', '&tab=export');
  assert.ok(r.body.total > 0);
  assert.ok(r.body.rows.every((x: any) => x.clientCnpj === '40005606000134'));
  assert.equal((await q('exportador', 'stock', '&tab=import')).body.total, 0);
});

test('despachante: documentos em que consta e clientes que o autorizaram', { skip }, async () => {
  const me = await call('/external/me', { cookie: ck.despachante });
  const clients = me.body.clients.map((c: any) => c.cnpj).sort();
  assert.deepEqual(clients, ['40005310000113', '40005347000141'], 'o vínculo revogado da Têxtil Serra não conta');
  const cargo = await q('despachante', 'cargo');
  assert.ok(cargo.body.total > 0);
  assert.ok(cargo.body.rows.every((r: any) => r.broker === 'Santos Despachos' || clients.includes(r.clientCnpj)));
  // filtrar por um cliente que não autorizou é recusado
  assert.equal((await q('despachante', 'brokerStock', `&client=${ids['40005384000150']}`)).status, 403);
  const own = await q('despachante', 'brokerStock', `&client=${ids['40005310000113']}`);
  assert.equal(own.status, 200);
  assert.ok(own.body.rows.every((r: any) => r.client === 'Importadora Atlântica'));
});

test('autorizar e revogar despachante pelo portal muda o que ele vê na hora', { skip }, async () => {
  const porto = ids['61203517000172'];
  const meBefore = await call('/external/me', { cookie: ck.despachante });
  assert.ok(!meBefore.body.clients.some((c: any) => c.cnpj === '40005458000158'));
  // a Importadora Atlântica autoriza a Porto Livre
  const g = await call('/external/links', { method: 'POST', cookie: ck.importador, body: { kind: 'customs_broker', granteeId: porto, notes: 'teste-e2e' } });
  assert.equal(g.status, 201, JSON.stringify(g.body));
  const dup = await call('/external/links', { method: 'POST', cookie: ck.importador, body: { kind: 'customs_broker', granteeId: porto, notes: 'teste-e2e' } });
  assert.equal(dup.status, 409);
  // não dá para autorizar uma empresa que não é despachante, nem em nome de outra empresa
  const bad = await call('/external/links', { method: 'POST', cookie: ck.importador, body: { kind: 'customs_broker', granteeId: ids['40005347000141'], notes: 'teste-e2e' } });
  assert.equal(bad.status, 400);
  const fake = await call('/external/links', { method: 'POST', cookie: ck.importador, body: { kind: 'customs_broker', grantorId: ids['40005384000150'], granteeId: ids['61203478000103'], notes: 'teste-e2e' } });
  assert.equal(fake.status, 409, 'o grantor informado é ignorado: vale a própria empresa (já autorizada)');
  // o despachante (outro) não revoga vínculo alheio
  assert.equal((await call(`/external/links/${g.body.id}/revoke`, { method: 'POST', cookie: ck.despachante })).status, 403);
  assert.equal((await call(`/external/links/${g.body.id}/revoke`, { method: 'POST', cookie: ck.importador })).status, 201);
  const links = await call('/external/links', { cookie: ck.importador });
  assert.ok(!links.body.some((l: any) => l.id === g.body.id), 'revogado sai da lista');
});

test('vínculo vencido não dá acesso', { skip }, async () => {
  const r = await db.query(
    `INSERT INTO company_links (tenant_id, kind, grantor_company_id, grantee_company_id, valid_from, valid_until, notes)
     SELECT tenant_id, 'customs_broker', $1, $2, current_date - 30, current_date - 1, 'teste-e2e' FROM companies WHERE id = $1 RETURNING id`,
    [ids['40005384000150'], ids['61203478000103']],
  );
  assert.ok(r.rowCount);
  const me = await call('/external/me', { cookie: ck.despachante });
  assert.ok(!me.body.clients.some((c: any) => c.cnpj === '40005384000150'));
});

test('Receita vê tudo do recinto; transportadora não entra', { skip }, async () => {
  const me = await call('/external/me', { cookie: ck.receita });
  assert.equal(me.body.profile, 'authority');
  const all = await q('receita', 'stock');
  const imp = await q('importador', 'stock');
  assert.ok(all.body.total > imp.body.total);
  assert.equal((await call('/external/queries/appointments?pageSize=1', { cookie: ck.receita })).status, 200);
  assert.equal((await call('/external/occupancy', { cookie: ck.receita })).status, 200);
  assert.equal((await call('/external/links', { cookie: ck.receita })).status, 403);
  assert.equal((await call('/external/me', { cookie: ck.transportadora })).status, 403);
});

test('armador: contêineres e navios da linha; sem tracking de carga', { skip }, async () => {
  const r = await q('armador', 'stock', '&tab=export');
  assert.equal(r.status, 200);
  assert.ok(r.body.rows.every((x: any) => x.line === null || x.line === 'Linha Azul'));
  assert.equal((await q('armador', 'tracking')).status, 403);
});

test('consultas: filtros e ordenação só com valores previstos', { skip }, async () => {
  assert.equal((await q('receita', 'stock', '&state=xyz')).status, 400);
  const sorted = await call('/external/queries/stock?sort=-dwellDays&pageSize=20', { cookie: ck.receita });
  const d = sorted.body.rows.map((r: any) => Number(r.dwellDays));
  assert.deepEqual(d, [...d].sort((a, b) => b - a));
  // coluna que não é de ordenar cai no padrão em vez de virar SQL
  assert.equal((await q('receita', 'stock', '&sort=client;drop table x')).status, 200);
});

test('documentos aduaneiros: cadastro, etapas em ordem e sem data futura', { skip }, async () => {
  const c = await call('/customs-docs', {
    method: 'POST',
    cookie: ck.ana,
    body: { facilityId: STS01, docType: 'DI', number: 'TESTE-E2E-1', direction: 'import', consigneeCompanyId: ids['40005310000113'], containers: ['msku7654328', 'MSKU7654328'], cifValueUsd: '' },
  });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.deepEqual(c.body.containers, ['MSKU7654328']);
  assert.equal(c.body.cifValueUsd, null, 'CIF vazio não vira zero');
  const wrongOwner = await call('/customs-docs', { method: 'POST', cookie: ck.ana, body: { facilityId: STS01, docType: 'DI', number: 'TESTE-E2E-2', direction: 'import', consigneeCompanyId: ids['61203478000103'] } });
  assert.equal(wrongOwner.body.fields?.consigneeCompanyId, 'catalog.invalidRef');
  const dup = await call('/customs-docs', { method: 'POST', cookie: ck.ana, body: { facilityId: STS01, docType: 'DI', number: 'TESTE-E2E-1', direction: 'import' } });
  assert.equal(dup.status, 409);
  const id = c.body.id;
  const reg = await call(`/customs-docs/${id}/milestone`, { method: 'POST', cookie: ck.ana, body: { milestone: 'registered' } });
  assert.ok(reg.body.milestones.registered);
  const early = await call(`/customs-docs/${id}/milestone`, { method: 'POST', cookie: ck.ana, body: { milestone: 'cleared', at: '2020-01-01T00:00:00Z' } });
  assert.equal(early.body.fields?.at, 'customs.errors.beforePrevious');
  const future = await call(`/customs-docs/${id}/milestone`, { method: 'POST', cookie: ck.ana, body: { milestone: 'cleared', at: new Date(Date.now() + 86400000).toISOString() } });
  assert.equal(future.body.fields?.at, 'customs.errors.future');
  const undo = await call(`/customs-docs/${id}/milestone`, { method: 'POST', cookie: ck.ana, body: { milestone: 'registered', undo: true } });
  assert.equal(undo.body.milestones.registered, null);
  assert.deepEqual(undo.body.events.map((e: any) => e.event), ['created', 'registered', 'reopened']);
  // o importador passa a ver o documento novo
  const seen = await q('importador', 'cargo', '&q=TESTE-E2E-1');
  assert.equal(seen.body.total, 1);
  const cancel = await call(`/customs-docs/${id}/cancel`, { method: 'POST', cookie: ck.ana, body: {} });
  assert.ok(cancel.body.cancelledAt);
  assert.equal((await q('importador', 'cargo', '&q=TESTE-E2E-1')).body.total, 0, 'cancelado some do portal');
});

test('trocar as linhas de um booking não solta os contêineres ligados a ele', { skip }, async () => {
  const b = (
    await db.query(
      `SELECT b.*, (SELECT count(*) FROM yard_inventory y JOIN booking_lines bl ON bl.id = y.booking_line_id WHERE bl.booking_id = b.id)::int AS linked
         FROM bookings b WHERE EXISTS (SELECT 1 FROM yard_inventory y JOIN booking_lines bl ON bl.id = y.booking_line_id WHERE bl.booking_id = b.id)
        ORDER BY b.booking_number LIMIT 1`,
    )
  ).rows[0];
  const lines = (await db.query(`SELECT * FROM booking_lines WHERE booking_id = $1 ORDER BY id`, [b.id])).rows;
  const r = await call(`/bookings/${b.id}`, {
    method: 'PATCH',
    cookie: ck.ana,
    body: {
      vesselVisitId: b.vessel_visit_id,
      shippingLineId: b.shipping_line_id,
      bookingNumber: b.booking_number,
      shipperCompanyId: b.shipper_company_id,
      overrideCutoff: true,
      lines: lines.map((l) => ({ podUnlocode: l.pod_unlocode ?? 'NLRTM', isoType: l.iso_type, quantity: l.quantity, isDangerous: l.is_dangerous, imoClass: l.imo_class, commodity: l.commodity })),
    },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const after = (await db.query(`SELECT count(*)::int AS n FROM yard_inventory y JOIN booking_lines bl ON bl.id = y.booking_line_id WHERE bl.booking_id = $1`, [b.id])).rows[0].n;
  assert.equal(after, b.linked);
});
