/**
 * Financeiro (fase 4):
 *  - quem consulta o quê (áreas por perfil) e só as notas cujo sacado é da pessoa (ou dos clientes do despachante);
 *  - raiz do CNPJ (filiais), filtros e total;
 *  - carga do billing por CSV e JSON (atualiza pelo id_billing, erros por linha) e pela pasta do servidor;
 *  - arquivos (PDF e XML), download só por quem vê; "Fatura Fácil" por tipo e não baixadas;
 *  - pré-fatura aprovada/contestada pelo armador e o CSV de respostas para o billing;
 *  - simulação de armazenagem pela tabela (conta conferida à mão) e tabelas que se sobrepõem.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { API, PDF, call, login, STS01, upload } from './helpers';

const skip = !process.env.DATABASE_ADMIN_URL && 'defina DATABASE_ADMIN_URL';
let db: Client;
const ck: Record<string, string> = {};
const t0 = new Date().toISOString();
const ATL = '40005310000113';
const ATL_BRANCH = '40005310000202'; // mesma raiz, outra filial

const csv = (rows: string[][]) =>
  ['id_billing;area;situacao;numero_nf;serie;nfe;emissao;vencimento;pagamento;valor;cnpj_sacado;nome_sacado;tipo_doc;numero_doc;navio;viagem;draft;ordem_servico;conteineres']
    .concat(rows.map((r) => r.join(';')))
    .join('\n');
const sendCsv = (body: string, name = 'carga.csv') =>
  upload('/finance/admin/import', ck.ana, {}, { name, type: 'text/csv', bytes: new TextEncoder().encode(body) });
const docByExt = async (cookie: string, area: string, number: string) =>
  (await call(`/finance/documents?area=${area}&number=${number}`, { cookie })).body.items?.[0];

before(async () => {
  if (skip) return;
  db = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await db.connect();
  for (const u of ['importador', 'exportador', 'despachante', 'armador', 'transportadora']) ck[u] = await login(`${u}@docka.dev`);
  ck.ana = await login('ana@docka.dev', { facilityId: STS01 });
});

after(async () => {
  if (skip) return;
  await db.query(`DELETE FROM billing_documents WHERE external_id LIKE 'E2E-%'`);
  await db.query(`DELETE FROM storage_tariffs WHERE name LIKE 'E2E%'`);
  await db.query(`DELETE FROM storage_simulations WHERE created_at >= $1`, [t0]);
  await db.query(`UPDATE billing_documents SET approval_status = NULL, approval_notes = NULL, approved_by = NULL, approved_at = NULL WHERE external_id LIKE 'DEMO-%'`);
  await db.end();
});

test('cada perfil consulta as suas áreas', { skip }, async () => {
  const me = async (who: string) => (await call('/finance/me', { cookie: ck[who] })).body;
  assert.deepEqual((await me('importador')).areas, ['import', 'export']);
  assert.equal((await me('importador')).simulate, true);
  assert.deepEqual((await me('armador')).areas, ['shipping_line', 'export']);
  assert.equal((await me('armador')).simulate, false);
  assert.equal((await call('/finance/me', { cookie: ck.transportadora })).status, 403);
  assert.equal((await call('/finance/documents?area=shipping_line', { cookie: ck.importador })).status, 403);
  assert.equal((await call('/finance/admin/documents', { cookie: ck.importador })).status, 403);
});

test('só as notas do sacado da pessoa; despachante vê as dos clientes', { skip }, async () => {
  const imp = (await call('/finance/documents?area=import', { cookie: ck.importador })).body;
  assert.ok(imp.total >= 12);
  assert.ok(imp.items.every((d: any) => d.payer.cnpj === ATL));
  assert.ok(imp.sum > 0);
  const broker = (await call('/finance/documents?area=import', { cookie: ck.despachante })).body;
  const payers = new Set(broker.items.map((d: any) => d.payer.cnpj));
  assert.ok(payers.has(ATL) && payers.has('61203478000103'), 'próprias e do cliente que autorizou');
  assert.ok(!payers.has('40005606000134'));
  const exp = (await call('/finance/documents?area=import', { cookie: ck.exportador })).body;
  assert.ok(exp.items.every((d: any) => d.payer.cnpj === '40005606000134'));
  // filtros: vencidas aparecem como vencidas; status "open"
  const overdue = imp.items.find((d: any) => d.overdue);
  assert.ok(overdue, 'a demonstração tem uma nota vencida');
  const open = (await call('/finance/documents?area=import&status=open', { cookie: ck.importador })).body;
  assert.ok(open.items.every((d: any) => ['issued', 'approved', 'pre_invoice'].includes(d.status)));
  // arquivo de outra empresa: não encontrado
  const f = imp.items[0].files[0];
  assert.equal((await fetch(`${API}/finance/documents/${imp.items[0].id}/files/${f.id}`, { headers: { Cookie: ck.exportador } })).status, 404);
  const dl = await fetch(`${API}/finance/documents/${imp.items[0].id}/files/${f.id}`, { headers: { Cookie: ck.importador } });
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get('content-type'), 'application/pdf');
  assert.ok((await dl.text()).includes('DEMONSTRACAO'), 'arquivo de demonstração gerado na hora');
});

test('carga do billing: CSV com erros por linha, atualização pelo id e raiz do CNPJ', { skip }, async () => {
  let r = await sendCsv(
    csv([
      ['E2E-1', 'importacao', 'emitida', '90001', '1', '2026990001', '01/12/2026', '16/12/2026', '', '1.234,56', ATL, 'Importadora Atlântica', 'DI', '26/0000001-1', '', '', '', 'OS-1', 'MSKU7654328'],
      ['E2E-2', 'importacao', 'emitida', '90002', '1', '', '2026-12-02', '2026-12-17', '', '500.00', ATL_BRANCH, 'Atlântica filial', '', '', '', '', '', '', ''],
      ['E2E-3', 'importacao', 'emitida', '90003', '1', '', '2026-12-02', '2026-12-17', '', '10', '11111111111111', 'X', '', '', '', '', '', '', ''],
      ['E2E-4', 'exportacao', 'xyz', '90004', '1', '', '2026-12-02', '', '', '10', ATL, 'X', '', '', '', '', '', '', ''],
    ]),
  );
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.rowsTotal, 4);
  assert.equal(r.body.rowsOk, 2);
  assert.deepEqual(r.body.errors.map((e: any) => [e.line, e.column, e.code]), [
    [4, 'cnpj_sacado', 'validation.cnpj'],
    [5, 'situacao', 'validation.invalid'],
  ]);
  let d = await docByExt(ck.importador, 'import', '90001');
  assert.equal(d.amount, 1234.56);
  assert.equal(d.issuedOn, '2026-12-01');
  assert.equal(d.customsDoc.type, 'DI');
  assert.deepEqual(d.containers, ['MSKU7654328']);
  // filial: só com a raiz
  assert.equal(await docByExt(ck.importador, 'import', '90002'), undefined);
  assert.equal((await call('/finance/documents?area=import&number=90002&root=true', { cookie: ck.importador })).body.items[0].payer.cnpj, ATL_BRANCH);
  assert.equal((await call('/finance/documents?area=import&number=90002&root=true', { cookie: ck.exportador })).body.total, 0, 'raiz só das próprias empresas');

  // a mesma nota chegando paga (JSON): atualiza
  r = await upload('/finance/admin/import', ck.ana, {}, {
    name: 'carga.json', type: 'application/json',
    bytes: new TextEncoder().encode(JSON.stringify([{ id_billing: 'E2E-1', area: 'import', situacao: 'emitida', numero_nf: '90001', emissao: '2026-12-01', pagamento: '2026-12-10', valor: 1234.56, cnpj_sacado: ATL }])),
  });
  assert.equal(r.body.rowsOk, 1);
  d = await docByExt(ck.importador, 'import', '90001');
  assert.equal(d.status, 'paid', 'com data de pagamento vira paga');
  assert.equal(d.paidOn, '2026-12-10');
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM billing_documents WHERE external_id = 'E2E-1'`)).rows[0].n, 1);
  assert.equal((await sendCsv('', 'vazio.csv')).status, 400);
});

test('arquivos da nota: PDF e XML, Fatura Fácil por tipo', { skip }, async () => {
  const d = await docByExt(ck.importador, 'import', '90001');
  let r = await upload(`/finance/admin/documents/${d.id}/files`, ck.ana, { kind: 'boleto' }, { name: 'boleto.pdf', type: 'application/pdf', bytes: PDF });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  r = await upload(`/finance/admin/documents/${d.id}/files`, ck.ana, { kind: 'nfe_xml' }, {
    name: 'nfe.xml', type: 'text/xml', bytes: new TextEncoder().encode('<?xml version="1.0"?><nfeProc><NFe/></nfeProc>'),
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.files.map((f: any) => f.kind).sort(), ['boleto', 'nfe_xml']);
  const xml = r.body.files.find((f: any) => f.kind === 'nfe_xml');
  const dl = await fetch(`${API}/finance/documents/${d.id}/files/${xml.id}`, { headers: { Cookie: ck.importador } });
  assert.equal(dl.headers.get('content-type'), 'application/xml');
  assert.match(dl.headers.get('content-disposition') ?? '', /^attachment/);
  assert.equal((await upload(`/finance/admin/documents/${d.id}/files`, ck.ana, { kind: 'nada' }, { name: 'x.pdf', type: 'application/pdf', bytes: PDF })).status, 400);

  const boletos = (await call('/finance/files?kind=boleto', { cookie: ck.importador })).body;
  assert.ok(boletos.items.length >= 1 && boletos.items.every((f: any) => f.kind === 'boleto' && f.document.payer.cnpj === ATL));
  const unpaid = (await call('/finance/files?unpaid=true', { cookie: ck.importador })).body;
  assert.ok(unpaid.items.every((f: any) => !f.document.paidOn));
  assert.ok(!unpaid.items.some((f: any) => f.document.id === d.id), 'paga não aparece em "não baixadas"');
});

test('pré-fatura: armador aprova ou contesta; billing lê as respostas', { skip }, async () => {
  const list = (await call('/finance/documents?area=shipping_line&status=pre_invoice', { cookie: ck.armador })).body;
  assert.ok(list.items.length >= 2);
  const [a, b] = list.items;
  let r = await call(`/finance/documents/${a.id}/approval`, { method: 'POST', cookie: ck.armador, body: { decision: 'contested' } });
  assert.equal(r.body.fields.notes, 'finance.errors.reasonRequired');
  r = await call(`/finance/documents/${a.id}/approval`, { method: 'POST', cookie: ck.armador, body: { decision: 'contested', notes: 'Overtime cobrado em dobro' } });
  assert.equal(r.body.approval.status, 'contested');
  r = await call(`/finance/documents/${b.id}/approval`, { method: 'POST', cookie: ck.armador, body: { decision: 'approved' } });
  assert.equal(r.body.approval.status, 'approved');
  const paid = (await call('/finance/documents?area=shipping_line&status=paid', { cookie: ck.armador })).body.items[0];
  assert.equal((await call(`/finance/documents/${paid.id}/approval`, { method: 'POST', cookie: ck.armador, body: { decision: 'approved' } })).status, 409);
  assert.equal((await call(`/finance/documents/${a.id}/approval`, { method: 'POST', cookie: ck.importador, body: { decision: 'approved' } })).status, 404);
  const out = await fetch(`${API}/finance/admin/approvals.csv`, { headers: { Cookie: ck.ana } });
  const text = await out.text();
  assert.match(text, /Overtime cobrado em dobro/);
  assert.ok(text.includes(a.externalId) && text.includes(b.externalId));
});

test('simulação de armazenagem pela tabela do terminal', { skip }, async () => {
  const base = { facilityId: STS01, regime: 'import', entryDate: '2026-12-01', exitDate: '2026-12-20', cifUsd: 100000, exchangeRate: 5.4, qty20: 1, qty40: 1 };
  const r = await call('/finance/simulations', { method: 'POST', cookie: ck.importador, body: base });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const res = r.body.result;
  // 20 dias: 7 + 7 + 6. CIF R$ 540.000. Períodos 0,25%/0,45%/0,65% contra mínimos 1.050/1.400/1.950.
  assert.equal(res.days, 20);
  assert.deepEqual(res.lines.map((l: any) => [l.fromDay, l.toDay, l.charged]), [[1, 7, 1350], [8, 14, 2430], [15, 20, 3510]]);
  assert.equal(res.storage, 7290);
  // serviços: THC2 380×2 + pesagem 95×2 + documentos 60
  assert.equal(res.total, 7290 + 760 + 190 + 60);
  // sem CIF: vale o mínimo
  const min = (await call('/finance/simulations', { method: 'POST', cookie: ck.importador, body: { ...base, cifUsd: 0, exchangeRate: 0 } })).body.result;
  assert.deepEqual(min.lines.map((l: any) => l.charged), [1050, 1400, 1950]);
  // períodos longos repetem o último
  const long = (await call('/finance/simulations', { method: 'POST', cookie: ck.importador, body: { ...base, exitDate: '2027-01-09' } })).body.result;
  assert.equal(long.days, 40);
  assert.deepEqual(long.lines.map((l: any) => l.days), [7, 7, 10, 10, 6]);
  // validações e sem tabela
  let e = await call('/finance/simulations', { method: 'POST', cookie: ck.importador, body: { ...base, exitDate: '2026-11-01' } });
  assert.equal(e.body.fields.exitDate, 'finance.errors.exitBeforeEntry');
  e = await call('/finance/simulations', { method: 'POST', cookie: ck.importador, body: { ...base, exchangeRate: 0 } });
  assert.equal(e.body.fields.exchangeRate, 'finance.errors.rateRequired');
  e = await call('/finance/simulations', { method: 'POST', cookie: ck.importador, body: { ...base, entryDate: '2025-06-01', exitDate: '2025-06-10' } });
  assert.equal(e.body.fields.entryDate, 'finance.errors.noTariff');
  assert.equal((await call('/finance/simulations', { method: 'POST', cookie: ck.armador, body: base })).status, 403);
  // cálculos realizados: os meus
  const hist = (await call('/finance/simulations', { cookie: ck.importador })).body;
  assert.ok(hist.length >= 3 && hist[0].result.days);
  assert.equal((await call('/finance/simulations', { cookie: ck.exportador })).body.some((h: any) => hist.some((x: any) => x.id === h.id)), false);
});

test('busca do documento para a simulação só entre os do cliente', { skip }, async () => {
  const doc = (
    await db.query(
      `SELECT d.doc_type, d.number FROM customs_documents d JOIN companies c ON c.id = d.consignee_company_id
        WHERE c.cnpj = $1 AND d.doc_type IN ('DI','DUIMP') ORDER BY d.number LIMIT 1`,
      [ATL],
    )
  ).rows[0];
  assert.ok(doc, 'seed com DI da Importadora Atlântica');
  const r = await call(`/finance/simulation-lookup?docType=${doc.doc_type}&docNumber=${encodeURIComponent(doc.number)}`, { cookie: ck.importador });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.docNumber, doc.number);
  assert.equal((await call(`/finance/simulation-lookup?docType=${doc.doc_type}&docNumber=${encodeURIComponent(doc.number)}`, { cookie: ck.exportador })).status, 404);
});

test('tabela de armazenagem: sem sobreposição de tabelas ativas', { skip }, async () => {
  const t = {
    facilityId: STS01, regime: 'import', name: 'E2E sobreposta', validFrom: '2026-06-01',
    periods: [{ days: 5, percentCif: 0.3, min20: 100, min40: 150 }], extras: [],
  };
  let r = await call('/finance/admin/tariffs', { method: 'POST', cookie: ck.ana, body: t });
  assert.equal(r.status, 409);
  assert.equal(r.body.fields.validFrom, 'finance.errors.overlap');
  r = await call('/finance/admin/tariffs', { method: 'POST', cookie: ck.ana, body: { ...t, active: false } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  r = await call('/finance/admin/tariffs', { method: 'POST', cookie: ck.ana, body: { ...t, name: 'E2E futura', validFrom: '2025-01-01', validTo: '2025-12-31' } });
  assert.equal(r.status, 201, 'período sem outra tabela ativa');
  r = await call('/finance/admin/tariffs', { method: 'POST', cookie: ck.ana, body: { ...t, name: 'E2E x', periods: [] } });
  assert.equal(r.body.fields.periods, 'finance.errors.noPeriods');
  assert.equal((await call('/finance/admin/tariffs', { cookie: ck.importador })).status, 403);
});

test('pasta do billing no servidor: notas e arquivos', { skip }, async () => {
  const info = (await call('/finance/admin/imports', { cookie: ck.ana })).body;
  const dir = info.folder as string;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'lote-1.csv'), csv([['E2E-F1', 'armador', 'pre_fatura', '', '', '', '2026-12-05', '2026-12-20', '', '2.000,00', '34028316000103', 'Linha Azul', '', '', 'NAVIO X', '001', 'DR-9', 'OS-9', '']]));
  writeFileSync(join(dir, 'E2E-F1__statement.pdf'), PDF);
  writeFileSync(join(dir, 'sem-padrao.pdf'), PDF);
  const r = await call('/finance/admin/poll', { method: 'POST', cookie: ck.ana });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const [notes, files] = r.body.imports;
  assert.equal(notes.rowsOk, 1);
  assert.equal(files.filesOk, 1);
  assert.equal(files.errors[0].code, 'finance.errors.fileName');
  assert.ok(!readdirSync(dir).some((n) => n.endsWith('.csv') || n.endsWith('.pdf')), 'lidos vão para processados');
  assert.ok(existsSync(join(dir, 'processados')));
  const d = (await call('/finance/documents?area=shipping_line&draft=DR-9', { cookie: ck.armador })).body.items[0];
  assert.equal(d.status, 'pre_invoice');
  assert.equal(d.files[0].kind, 'statement');
});
