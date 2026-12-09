/**
 * Tabela NCM e mercadorias: importar o arquivo do Classif (JSON) ou CSV, buscar por código e por
 * palavras, navegar pelos níveis, e a mercadoria só aceitar um subitem que existe e vale.
 * Usa o capítulo 99 (não existe na NCM) e apaga tudo no fim.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { call, login, STS01, upload } from './helpers';

const skip = !process.env.DATABASE_ADMIN_URL && 'defina DATABASE_ADMIN_URL';
let db: Client;
let ana = '';

const json = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
const CLASSIF = {
  Data_Ultima_Atualizacao_NCM: 'Vigente em 01/12/2026',
  Ato: 'Teste Docka',
  Nomenclaturas: [
    { Codigo: '99', Descricao: 'Capítulo de teste do Docka.', Data_Inicio: '01/04/2022', Data_Fim: '31/12/9999', Tipo_Ato_Ini: 'Res Teste', Numero_Ato_Ini: '1', Ano_Ato_Ini: '2026' },
    { Codigo: '99.01', Descricao: 'Mercadorias de teste.', Data_Inicio: '01/04/2022', Data_Fim: '31/12/9999' },
    { Codigo: '9901.1', Descricao: '- <i>Café</i> de teste:', Data_Inicio: '01/04/2022', Data_Fim: '31/12/9999' },
    { Codigo: '9901.11.00', Descricao: '-- Não torrado', Data_Inicio: '01/04/2022', Data_Fim: '31/12/9999' },
    { Codigo: '9901.12.00', Descricao: '-- Torrado', Data_Inicio: '01/04/2022', Data_Fim: '31/12/9999' },
    { Codigo: '9901.90.00', Descricao: '- Outros', Data_Inicio: '01/04/2022', Data_Fim: '31/12/2025' },
  ],
};
const product = (code: string, extra: Record<string, unknown>) => ({ code, name: 'Café de teste', cargoKind: 'general_cargo', defaultUom: 'kg', ...extra });

before(async () => {
  if (skip) return;
  db = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await db.connect();
  ana = await login('ana@docka.dev', { facilityId: STS01 });
});

after(async () => {
  if (skip) return;
  await db.query(`DELETE FROM products WHERE code LIKE 'TESTE_NCM%'`);
  await db.query(`DELETE FROM ncm_codes WHERE code LIKE '99%'`);
  await db.query(`DELETE FROM ncm_imports WHERE file_name LIKE 'teste-ncm%'`);
  await db.end();
});

test('importa o JSON do Classif: limpa textos, monta níveis e caminho', { skip }, async () => {
  const r = await upload('/ncm/import', ana, {}, { name: 'teste-ncm.json', type: 'application/json', bytes: json(CLASSIF) });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.total, 6);
  assert.equal(r.body.fullTable, false, 'arquivo parcial não vence os outros códigos');
  assert.equal(r.body.tableDate, 'Vigente em 01/12/2026');
  const row = await db.query(`SELECT level, parent, description, full_text, end_date FROM ncm_codes WHERE code = '99011200'`);
  assert.equal(row.rows[0].level, 8);
  assert.equal(row.rows[0].parent, '99011');
  assert.equal(row.rows[0].description, 'Torrado');
  assert.equal(row.rows[0].full_text, 'Capítulo de teste do Docka. › Mercadorias de teste. › Café de teste: › Torrado');
  assert.equal(row.rows[0].end_date, null, '31/12/9999 = sem fim');
});

test('importar de novo não muda nada; CSV atualiza o texto', { skip }, async () => {
  const again = await upload('/ncm/import', ana, {}, { name: 'teste-ncm.json', type: 'application/json', bytes: json(CLASSIF) });
  assert.equal(again.body.added, 0);
  assert.equal(again.body.changed, 0);
  const csv = 'Código;Descrição;Data Início\n9901.12.00;"-- Torrado, em grão";01/04/2022\n';
  const r = await upload('/ncm/import', ana, {}, { name: 'teste-ncm.csv', type: 'text/csv', bytes: new TextEncoder().encode(csv) });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.changed, 1);
  const row = await db.query(`SELECT description, full_text FROM ncm_codes WHERE code = '99011200'`);
  assert.equal(row.rows[0].description, 'Torrado, em grão');
  assert.match(row.rows[0].full_text, /Café de teste: › Torrado, em grão$/);
});

test('arquivo errado é recusado com o motivo', { skip }, async () => {
  const pdf = await upload('/ncm/import', ana, {}, { name: 'teste-ncm.pdf', type: 'application/pdf', bytes: new TextEncoder().encode('%PDF-1.4') });
  assert.equal(pdf.status, 400);
  assert.equal(pdf.body.fields.file, 'ncm.errors.format');
  const bad = await upload('/ncm/import', ana, {}, { name: 'teste-ncm.json', type: 'application/json', bytes: new TextEncoder().encode('{nada') });
  assert.equal(bad.body.fields.file, 'ncm.errors.badJson');
});

test('busca por código com pontos, por palavras sem acento e navegação', { skip }, async () => {
  const byCode = await call('/ncm?q=9901.1', { cookie: ana });
  assert.deepEqual(byCode.body.map((x: any) => x.code), ['99011', '99011100', '99011200']);
  const byWords = await call('/ncm?q=cafe%20nao%20torrado&leaves=1', { cookie: ana });
  assert.deepEqual(byWords.body.map((x: any) => x.code), ['99011100']);
  const d = await call('/ncm/9901', { cookie: ana });
  assert.equal(d.status, 200);
  assert.deepEqual(d.body.path.map((p: any) => p.code), ['99', '9901']);
  assert.deepEqual(d.body.items.map((x: any) => x.code), ['99011', '99019000']);
  assert.equal(d.body.items[1].expired, true);
  const st = await call('/ncm/status', { cookie: ana });
  assert.ok(st.body.leaves >= 3);
  assert.equal(st.body.canImport, true);
});

test('mercadoria: só subitem que existe e vale; grava só os dígitos; anuências', { skip }, async () => {
  const old = await call('/catalog/products', { method: 'POST', cookie: ana, body: product('TESTE_NCM1', { ncm: '9901.90.00' }) });
  assert.equal(old.status, 400);
  assert.equal(old.body.fields.ncm, 'validation.ncmExpired');
  const none = await call('/catalog/products', { method: 'POST', cookie: ana, body: product('TESTE_NCM1', { ncm: '9901.55.00' }) });
  assert.equal(none.body.fields.ncm, 'validation.ncmUnknown');
  const ok = await call('/catalog/products', {
    method: 'POST',
    cookie: ana,
    body: product('TESTE_NCM1', { ncm: '9901.11.00', licenses: 'mapa,anvisa', needsCold: true, tempMin: -18, tempMax: -12 }),
  });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.values.ncm, '99011100');
  assert.deepEqual(ok.body.values.licenses, ['mapa', 'anvisa']);
  assert.match(ok.body.labels.ncm, /Não torrado$/);
  const bad = await call(`/catalog/products/${ok.body.id}`, { method: 'PATCH', cookie: ana, body: { licenses: ['mapa', 'pirata'] } });
  assert.equal(bad.status, 400);
  const d = await call('/ncm/99011100', { cookie: ana });
  assert.equal(d.body.products, 1);
});

test('NCM que deixa de valer aparece para revisar e não trava a edição do resto', { skip }, async () => {
  await db.query(`UPDATE ncm_codes SET end_date = current_date - 1 WHERE code = '99011100'`);
  const st = await call('/ncm/status', { cookie: ana });
  assert.ok(st.body.issues.some((i: any) => i.code === 'TESTE_NCM1' && i.problem === 'expired'));
  const id = st.body.issues.find((i: any) => i.code === 'TESTE_NCM1').id;
  const r = await call(`/catalog/products/${id}`, { method: 'PATCH', cookie: ana, body: { name: 'Café de teste (novo nome)' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

test('importar exige a permissão; consultar, não', { skip }, async () => {
  const carlos = await login('carlos@docka.dev', { facilityId: STS01 });
  assert.equal((await call('/ncm?q=9901', { cookie: carlos })).status, 200);
  const r = await upload('/ncm/import', carlos, {}, { name: 'teste-ncm.json', type: 'application/json', bytes: json(CLASSIF) });
  assert.equal(r.status, 403);
});
