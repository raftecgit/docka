/**
 * Teste de ponta a ponta da API de empresas (com login de verdade).
 *   npm run build -w @docka/api && npm run test:e2e -w @docka/api
 */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, login, STS01, uniqueCnpj } from './helpers';

let ana = '';
let bruno = '';
before(async () => {
  ana = await login('ana@docka.dev', { facilityId: STS01 });
  bruno = await login('bruno@docka.dev');
});

test('sem sessão: 401 traduzido', async () => {
  const r = await call('/companies', { lang: 'es' });
  assert.equal(r.status, 401);
  assert.equal(r.body.code, 'errors.sessionExpired');
  assert.match(r.body.message, /sesión/);
});

test('validação devolve campos e mensagem no idioma pedido', async () => {
  const r = await call('/companies', { method: 'POST', cookie: ana, lang: 'en-US,en;q=0.9', body: { companyType: 'trucking', legalName: '', cnpj: '11222333000182', uf: 'sao' } });
  assert.equal(r.status, 400);
  assert.equal(r.body.message, 'Please check the highlighted fields.');
  assert.deepEqual(r.body.fields, { legalName: 'validation.required', cnpj: 'registry.taxIdInvalid', uf: 'validation.uf' });
});

test('criar, duplicar, editar, contatos e histórico', async () => {
  const cnpj = uniqueCnpj();
  const created = await call('/companies', { method: 'POST', cookie: ana, body: { companyType: 'cargo_owner', legalName: 'Café São Bento Exportadora Ltda.', tradeName: 'Café São Bento', cnpj, city: 'Varginha', uf: 'mg' } });
  assert.equal(created.status, 201);
  assert.equal(created.body.status, 'pending');
  assert.equal(created.body.uf, 'MG');
  const id = created.body.id;

  const dup = await call('/companies', { method: 'POST', cookie: ana, lang: 'es', body: { companyType: 'cargo_owner', legalName: 'Outra', cnpj } });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.code, 'companies.duplicate');

  const upd = await call(`/companies/${id}`, { method: 'PATCH', cookie: ana, body: { status: 'active', email: 'export@saobento.com.br' } });
  assert.equal(upd.status, 200);
  assert.equal(upd.body.status, 'active');

  await call(`/companies/${id}/contacts`, { method: 'POST', cookie: ana, body: { name: 'Exportação', isPrimary: true } });
  await call(`/companies/${id}/contacts`, { method: 'POST', cookie: ana, body: { name: 'Financeiro', isPrimary: true } });
  const detail = await call(`/companies/${id}`, { cookie: ana });
  const primaries = detail.body.contacts.filter((c: { isPrimary: boolean }) => c.isPrimary).map((c: { name: string }) => c.name);
  assert.deepEqual(primaries, ['Financeiro'], 'só um contato principal');

  const hist = await call(`/companies/${id}/history`, { cookie: ana });
  const statusChange = hist.body.find((h: any) => h.entity === 'company' && h.action === 'update');
  assert.ok(statusChange, 'alteração registrada pela auditoria do banco');
  assert.ok(statusChange.changes.some((c: any) => c.field === 'status' && c.before === 'pending' && c.after === 'active'));
  assert.equal(statusChange.actorName, 'Ana Ribeiro');

  const search = await call('/companies?q=sao%20bento&status=all', { cookie: ana });
  assert.ok(search.body.items.some((c: { id: string }) => c.id === id), 'busca ignora acentos');
});

test('isolamento: outro cliente não enxerga nem altera', async () => {
  const list = await call('/companies?status=all', { cookie: ana });
  const someId = list.body.items[0].id;
  const other = await call(`/companies/${someId}`, { cookie: bruno, lang: 'en' });
  assert.equal(other.status, 404);
  assert.equal(other.body.message, 'Company not found.');
  const patch = await call(`/companies/${someId}`, { method: 'PATCH', cookie: bruno, body: { phone: '0' } });
  assert.equal(patch.status, 404);
  const otherList = await call('/companies?status=all', { cookie: bruno });
  assert.ok(otherList.body.items.every((c: { id: string }) => !list.body.items.some((x: { id: string }) => x.id === c.id)));
});
