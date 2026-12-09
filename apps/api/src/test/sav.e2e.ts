/**
 * SAV completo (fase 2):
 *  - notas fiscais: chave de acesso (módulo 11) e chave que não confere com número/série/emitente;
 *  - booking de carga solta e a NF dela liberando a operação D02;
 *  - registro eletrônico da transportadora: validações, conferência OK/NOK pelo terminal e o efeito
 *    no agendamento (P06 liberado, pendente de liberação, sem registro);
 *  - operação do SAV que não combina com o tipo de operação;
 *  - averbação: despachante pede, terminal nega sem motivo (recusado), averba e o documento
 *    aduaneiro fica averbado; transportadora só pede PCI;
 *  - permissões de cada perfil.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { call, login, STS01 } from './helpers';

const skip = !process.env.DATABASE_ADMIN_URL && 'defina DATABASE_ADMIN_URL';
const CARLOS = 'd0000000-0000-0000-0000-000000000007';
const RKT = 'e0000000-0000-0000-0000-000000000011';
const PLANALTO = '40005606000134';
let db: Client;
const ck: Record<string, string> = {};
const ops: Record<string, string> = {};
let ncmSeeded = false;
const created = { regs: [] as string[], nfs: [] as string[], avs: [] as string[] };

/** Chave de acesso com o dígito verificador certo. */
function nfeKey(number: number, series = 1, cnpj = PLANALTO) {
  const yymm = new Date().toISOString().slice(2, 7).replace('-', '');
  const k = `35${yymm}${cnpj}55${String(series).padStart(3, '0')}${String(number).padStart(9, '0')}1${String(number).padStart(8, '0')}`;
  let s = 0;
  for (let i = 0; i < 43; i++) s += Number(k[42 - i]) * (2 + (i % 8));
  const r = 11 - (s % 11);
  return k + (r >= 10 ? 0 : r);
}
const today = () => new Date().toISOString().slice(0, 10);

before(async () => {
  if (skip) return;
  db = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await db.connect();
  for (const u of ['transportadora', 'despachante', 'exportador', 'importador']) ck[u] = await login(`${u}@docka.dev`);
  ck.ana = await login('ana@docka.dev', { facilityId: STS01 });
  // a tabela NCM precisa estar carregada para a nota conferir o código
  ncmSeeded = !(await db.query(`SELECT 1 FROM ncm_codes WHERE code = '09011110'`)).rowCount;
  if (ncmSeeded)
    await db.query(`INSERT INTO ncm_codes (code, level, parent, description, full_text, search) VALUES ('09011110', 8, '0901111', 'Em grão', 'Café › não torrado › em grão', 'cafe nao torrado em grao')`);
  for (const o of (await call('/catalog-options/operation_types', { cookie: ck.ana })).body) ops[o.label.match(/\((\w+)\)$/)[1]] = o.id;
});

after(async () => {
  if (skip) return;
  await db.query(`DELETE FROM electronic_registrations WHERE id = ANY($1::uuid[])`, [created.regs]);
  await db.query(`DELETE FROM fiscal_invoices WHERE id = ANY($1::uuid[])`, [created.nfs]);
  await db.query(`DELETE FROM averbacao_requests WHERE id = ANY($1::uuid[])`, [created.avs]);
  await db.query(`DELETE FROM customs_documents WHERE number LIKE 'TESTE-E2E%'`);
  await db.query(`DELETE FROM bookings WHERE booking_number LIKE 'CSE2E%'`);
  if (ncmSeeded) await db.query(`DELETE FROM ncm_codes WHERE code = '09011110'`);
  // devolve o RE-900002 ao estado do seed
  await db.query(`UPDATE electronic_registrations SET status = 'pending', flags = '{"nf":"ok","bl":"ok","cpf":"ok","di":"nok"}', released_at = NULL WHERE number = 'RE-900002'`);
  await db.end();
});

test('as 26 operações e os tipos de operação novos', { skip }, async () => {
  for (const c of ['IMP_FULL_IN', 'SCAN_WEIGH', 'EMPTY_RELEASE', 'BREAKBULK_IN', 'BREAKBULK_OUT', 'IMP_FULL', 'EXP_FULL', 'EMPTY_RETURN', 'EMPTY_PICKUP']) assert.ok(ops[c], c);
});

test('permissões: cada perfil vê só as telas do SAV que lhe cabem', { skip }, async () => {
  for (const [who, path, code] of [
    ['transportadora', '/sav/registrations', 200],
    ['transportadora', '/sav/release/registrations', 403],
    ['exportador', '/sav/registrations', 403],
    ['exportador', '/sav/nfs', 200],
    ['exportador', '/sav/bookings', 200],
    ['exportador', '/sav/averbacoes', 403],
    ['despachante', '/sav/averbacoes', 200],
    ['despachante', '/sav/release/averbacoes', 403],
    ['importador', '/sav/registrations', 403],
    ['importador', '/sav/release/averbacoes', 403],
    ['ana', '/sav/release/registrations', 200],
    ['ana', '/sav/release/averbacoes', 200],
  ] as const) {
    assert.equal((await call(path, { cookie: ck[who] })).status, code, `${who} ${path}`);
  }
});

test('booking de carga solta e NF: chave de acesso validada e operação D02 liberada', { skip }, async () => {
  const opt = (await call('/sav/booking-options', { cookie: ck.exportador })).body;
  const visit = opt.visits.find((v: any) => v.line_id) ?? opt.visits[0];
  const base = { vesselVisitId: visit.id, shippingLineId: visit.line_id ?? opt.lines[0].id, purpose: 'via_warehouse', podUnlocode: 'NLRTM', lines: [{ isoType: '22G1', quantity: 2 }] };
  // filho sem booking mãe
  const child = await call('/sav/bookings', { method: 'POST', cookie: ck.exportador, body: { ...base, bookingNumber: 'CSE2E0002', category: 'child' } });
  assert.equal(child.status, 400);
  assert.equal(child.body.fields.masterBookingNumber, 'validation.required');
  const bk = await call('/sav/bookings', { method: 'POST', cookie: ck.exportador, body: { ...base, bookingNumber: 'CSE2E0001' } });
  assert.equal(bk.status, 201, JSON.stringify(bk.body));
  assert.equal(bk.body.state, 'noNf');
  assert.equal(bk.body.exporter.cnpj, PLANALTO, 'em branco: a própria empresa');

  const nf = {
    facilityId: STS01, purpose: 'export_breakbulk', number: 98101, series: 1, issuedOn: today(), cfop: '7101', issuerCnpj: PLANALTO, issuerName: 'Café Planalto',
    bookingNumber: 'CSE2E0001', totalValue: 125000,
    items: [{ ncm: '0901.11.10', description: 'Café verde em grão', quantity: 320, packaging: 'Saca', grossWeightKg: 19360, netWeightKg: 19200 }],
  };
  // dígito verificador errado
  const badKey = nfeKey(98101).slice(0, 43) + ((Number(nfeKey(98101)[43]) + 1) % 10);
  let r = await call('/sav/nfs', { method: 'POST', cookie: ck.exportador, body: { ...nf, accessKey: badKey } });
  assert.equal(r.status, 400);
  assert.equal(r.body.fields.accessKey, 'sav.errors.nfeKey');
  // chave de outra nota
  r = await call('/sav/nfs', { method: 'POST', cookie: ck.exportador, body: { ...nf, accessKey: nfeKey(98102) } });
  assert.equal(r.status, 400);
  assert.equal(r.body.fields.number, 'sav.errors.keyMismatch');
  // NCM que não existe na tabela
  r = await call('/sav/nfs', { method: 'POST', cookie: ck.exportador, body: { ...nf, items: [{ ...nf.items[0], ncm: '99999999' }] } });
  assert.equal(r.status, 400);
  assert.equal(r.body.fields['items.0.ncm'], 'validation.ncmUnknown', JSON.stringify(r.body));
  // líquido maior que bruto
  r = await call('/sav/nfs', { method: 'POST', cookie: ck.exportador, body: { ...nf, items: [{ ...nf.items[0], netWeightKg: 20000 }] } });
  assert.equal(r.body.fields['items.0.netWeightKg'], 'sav.errors.netOverGross');

  // D02 antes da NF: booking ok, falta a NF
  const draft = {
    facilityId: STS01, operationTypeId: ops.BREAKBULK_IN, savOperation: 'D02', driverId: CARLOS, vehicleId: RKT,
    items: [{ bookingNumber: 'CSE2E0001', description: 'Café verde em grão', packages: 320, grossWeightKg: 19360 }],
  };
  let chk = await call('/appointments/check', { method: 'POST', cookie: ck.transportadora, body: draft });
  assert.equal(chk.status, 201, JSON.stringify(chk.body));
  const keys = (c: any) => c.body.checks.filter((x: any) => x.key.startsWith('sav.')).map((x: any) => x.key);
  assert.deepEqual(keys(chk), ['sav.bookingOk', 'sav.nfBreakbulkMissing']);

  r = await call('/sav/nfs', { method: 'POST', cookie: ck.exportador, body: { ...nf, accessKey: nfeKey(98101) } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  created.nfs.push(r.body.id);
  assert.equal(r.body.state, 'registered');
  assert.equal(r.body.items[0].ncm, '09011110');
  const dup = await call('/sav/nfs', { method: 'POST', cookie: ck.exportador, body: { ...nf, accessKey: nfeKey(98101) } });
  assert.equal(dup.status, 409);

  chk = await call('/appointments/check', { method: 'POST', cookie: ck.transportadora, body: draft });
  assert.deepEqual(keys(chk), ['sav.bookingOk', 'sav.nfOk']);
  const list = (await call('/sav/bookings?q=CSE2E0001', { cookie: ck.exportador })).body;
  assert.equal(list.items[0].state, 'nf');
  assert.equal(list.items[0].nfs, 1);
});

test('operação do SAV precisa combinar com o tipo de operação e a chave', { skip }, async () => {
  const base = { facilityId: STS01, driverId: CARLOS, vehicleId: RKT };
  let r = await call('/appointments/check', { method: 'POST', cookie: ck.transportadora, body: { ...base, operationTypeId: ops.IMP_FULL, savOperation: 'D04', items: [{ containerNumber: 'MSKU7654328', bookingNumber: 'CSE2E9999' }] } });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.fields.savOperation, 'sav.errors.wrongBase');
  // P06 pede DI/DUIMP/DSI/DA
  r = await call('/appointments/check', {
    method: 'POST', cookie: ck.transportadora,
    body: { ...base, operationTypeId: ops.IMP_FULL, savOperation: 'P06', items: [{ containerNumber: 'MSKU8076250', customsDocType: 'CTAC', customsDocNumber: 'X1234' }] },
  });
  assert.equal(r.status, 400);
  assert.equal(r.body.fields['items.0.customsDocType'], 'sav.errors.docType');
  // D04 sem NF de contêiner
  r = await call('/appointments/check', {
    method: 'POST', cookie: ck.transportadora,
    body: { ...base, operationTypeId: ops.EXP_FULL, savOperation: 'D04', items: [{ bookingNumber: 'CSE2E9999', containerNumber: 'MSKU7654328' }] },
  });
  assert.ok(r.body.checks.some((c: any) => c.key === 'sav.nfMissing' && c.level === 'error'), JSON.stringify(r.body.checks));
  assert.equal(r.body.blocking, true);
});

test('registro eletrônico: validações, conferência do terminal e efeito no agendamento', { skip }, async () => {
  // um documento DI com contêiner válido no pátio e ainda sem registro
  const doc = (
    await db.query(
      `SELECT d.doc_type, d.number, u.container_number AS ctr FROM customs_documents d JOIN customs_document_units u ON u.document_id = d.parent_id
         JOIN yard_inventory y ON y.container_number = u.container_number AND y.departed_at IS NULL
        WHERE d.doc_type = 'DI' AND container_number_ok(u.container_number)
          AND NOT EXISTS (SELECT 1 FROM electronic_registrations r WHERE u.container_number = ANY(r.container_numbers) AND r.status IN ('pending','released','scheduled'))
        ORDER BY d.number DESC LIMIT 1`,
    )
  ).rows[0];
  assert.ok(doc, 'seed sem DI disponível');
  const look = await call(`/sav/lookup-document?type=DI&number=${encodeURIComponent(doc.number)}`, { cookie: ck.transportadora });
  assert.equal(look.status, 200);
  assert.ok(look.body.containers.includes(doc.ctr));
  assert.equal((await call('/sav/lookup-document?type=DI&number=NAO-EXISTE', { cookie: ck.transportadora })).status, 404);

  const body = {
    facilityId: STS01, kind: 'import_container', docType: 'DI', docNumber: doc.number, vehicleId: RKT, driverId: CARLOS, truckConfig: 'bug1',
    ctrcNumber: '99001', ctrcDate: today(), transportNf: { number: 7001, series: 1, issuedOn: today(), cfop: '5353', icmsValue: 10, totalValue: 100 },
    containers: [{ number: doc.ctr, seals: [{ code: 'ML-E2E01', type: 'armador' }] }],
  };
  // documento de outro tipo, contêiner fora do documento, 2 contêineres em carreta de 1 bug, CFOP inválido
  let r = await call('/sav/registrations', { method: 'POST', cookie: ck.transportadora, body: { ...body, docType: 'CTAC' } });
  assert.equal(r.body.fields.docType, 'sav.errors.docType');
  r = await call('/sav/registrations', { method: 'POST', cookie: ck.transportadora, body: { ...body, containers: [{ number: 'MSKU7654328', seals: [] }] } });
  assert.equal(r.body.fields['containers.0.number'], 'sav.errors.containerNotInDoc');
  r = await call('/sav/registrations', { method: 'POST', cookie: ck.transportadora, body: { ...body, containers: [body.containers[0], { number: 'MSKU7654328', seals: [] }] } });
  assert.equal(r.body.fields.truckConfig, 'sav.errors.twoNeedsBug2');
  r = await call('/sav/registrations', { method: 'POST', cookie: ck.transportadora, body: { ...body, transportNf: { ...body.transportNf, cfop: '53' } } });
  assert.equal(r.body.fields['transportNf.cfop'], 'sav.errors.cfop');
  // o despachante não faz registro eletrônico
  assert.equal((await call('/sav/registrations', { method: 'POST', cookie: ck.despachante, body })).status, 403);

  r = await call('/sav/registrations', { method: 'POST', cookie: ck.transportadora, body });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const reg = r.body;
  created.regs.push(reg.id);
  assert.match(reg.number, /^RE-\d{6}$/);
  assert.equal(reg.status, 'pending');
  assert.deepEqual(reg.requiredFlags, ['nf', 'bl', 'ex', 'icms', 'di', 'ad', 'sc', 'cpf', 'val']);
  const again = await call('/sav/registrations', { method: 'POST', cookie: ck.transportadora, body });
  assert.equal(again.body.fields['containers.0.number'], 'sav.errors.alreadyRegistered');

  // P06: registro aguardando conferência deixa o agendamento pendente de liberação
  const draft = {
    facilityId: STS01, operationTypeId: ops.IMP_FULL, savOperation: 'P06', driverId: CARLOS, vehicleId: RKT,
    items: [{ containerNumber: doc.ctr, customsDocType: 'DI', customsDocNumber: doc.number }],
  };
  const sav = (c: any) => c.body.checks.find((x: any) => x.key.startsWith('sav.'));
  let chk = await call('/appointments/check', { method: 'POST', cookie: ck.transportadora, body: draft });
  assert.equal(sav(chk).key, 'sav.regPending');
  assert.equal(sav(chk).values.number, reg.number);

  // o terminal confere: um NOK mantém pendente; tudo OK libera
  const f1 = await call(`/sav/release/registrations/${reg.id}/flags`, { method: 'POST', cookie: ck.ana, body: { flags: { nf: 'ok', di: 'nok' }, notes: 'DI sem desembaraço' } });
  assert.equal(f1.status, 201, JSON.stringify(f1.body));
  assert.equal(f1.body.status, 'pending');
  assert.equal(f1.body.flags.di, 'nok');
  assert.equal((await call(`/sav/release/registrations/${reg.id}/flags`, { method: 'POST', cookie: ck.transportadora, body: { flags: { di: 'ok' } } })).status, 403);
  const all = Object.fromEntries(reg.requiredFlags.map((k: string) => [k, 'ok']));
  const f2 = await call(`/sav/release/registrations/${reg.id}/flags`, { method: 'POST', cookie: ck.ana, body: { flags: all } });
  assert.equal(f2.body.status, 'released');
  assert.ok(f2.body.releasedAt);
  chk = await call('/appointments/check', { method: 'POST', cookie: ck.transportadora, body: draft });
  assert.equal(sav(chk).key, 'sav.regOk');

  // RE-900002 (seed) continua pendente; contêiner sem registro bloqueia
  const pend = (await db.query(`SELECT doc_number, container_numbers[1] AS ctr FROM electronic_registrations WHERE number = 'RE-900002'`)).rows[0];
  chk = await call('/appointments/check', { method: 'POST', cookie: ck.transportadora, body: { ...draft, items: [{ containerNumber: pend.ctr, customsDocType: 'DI', customsDocNumber: pend.doc_number }] } });
  assert.equal(sav(chk).key, 'sav.regPending');
  assert.equal(chk.body.status, 'pending_release');
  chk = await call('/appointments/check', { method: 'POST', cookie: ck.transportadora, body: { ...draft, items: [{ containerNumber: 'MSKU7654328', customsDocType: 'DI', customsDocNumber: doc.number }] } });
  assert.equal(sav(chk).key, 'sav.regMissing');
  assert.equal(chk.body.blocking, true);

  // a lista da transportadora mostra o registro; cancelar volta a liberar o contêiner
  const mine = (await call(`/sav/registrations?status=all&q=${reg.number}`, { cookie: ck.transportadora })).body;
  assert.equal(mine.items[0].id, reg.id);
  const c = await call(`/sav/registrations/${reg.id}/cancel`, { method: 'POST', cookie: ck.transportadora });
  assert.equal(c.body.status, 'cancelled');
  chk = await call('/appointments/check', { method: 'POST', cookie: ck.transportadora, body: draft });
  assert.equal(sav(chk).key, 'sav.regMissing');
});

test('averbação: despachante pede, terminal averba e o documento fica averbado', { skip }, async () => {
  const body = {
    facilityId: STS01, kind: 'declaration', docType: 'DI', docNumber: 'TESTE-E2E-DI-1', importerCnpj: '40.005.310/0001-13', importerName: 'Importadora Atlântica',
    clearedOn: today(), containers: ['MSKU7654328'],
  };
  const a = await call('/sav/averbacoes', { method: 'POST', cookie: ck.despachante, body });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  created.avs.push(a.body.id);
  assert.match(a.body.number, /^AV-\d{6}$/);
  assert.equal(a.body.status, 'requested');
  const dup = await call('/sav/averbacoes', { method: 'POST', cookie: ck.despachante, body });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.fields.docNumber, 'sav.errors.averbacaoExists');

  // negar e divergência pedem motivo
  const no = await call(`/sav/release/averbacoes/${a.body.id}/decide`, { method: 'POST', cookie: ck.ana, body: { decision: 'denied' } });
  assert.equal(no.status, 400);
  assert.equal(no.body.fields.notes, 'sav.errors.reasonRequired');
  assert.equal((await call(`/sav/release/averbacoes/${a.body.id}/decide`, { method: 'POST', cookie: ck.despachante, body: { decision: 'approved' } })).status, 403);
  const ok = await call(`/sav/release/averbacoes/${a.body.id}/decide`, { method: 'POST', cookie: ck.ana, body: { decision: 'approved', transportReleased: true } });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.status, 'approved');
  assert.equal(ok.body.transportReleased, true);
  const doc = (await db.query(`SELECT averbacao_at, cleared_at, broker_company_id FROM customs_documents WHERE doc_type = 'DI' AND number = 'TESTE-E2E-DI-1'`)).rows[0];
  assert.ok(doc?.averbacao_at && doc.cleared_at && doc.broker_company_id, 'documento aduaneiro averbado');
  const ctr = await db.query(`SELECT 1 FROM customs_document_units u JOIN customs_documents d ON d.id = u.document_id WHERE d.number = 'TESTE-E2E-DI-1' AND u.container_number = 'MSKU7654328'`);
  assert.equal(ctr.rowCount, 1);
  // já respondida: não muda
  const again = await call(`/sav/release/averbacoes/${a.body.id}/decide`, { method: 'POST', cookie: ck.ana, body: { decision: 'denied', notes: 'x' } });
  assert.equal(again.status, 409);
  // o despachante vê a resposta
  const mine = (await call('/sav/averbacoes?status=all&q=TESTE-E2E-DI-1', { cookie: ck.despachante })).body;
  assert.equal(mine.items[0].status, 'approved');
});

test('averbação PCI: transportadora só pede PCI, com CEs que existem', { skip }, async () => {
  const pci = { facilityId: STS01, kind: 'pci', docType: 'PCI', docNumber: 'TESTE-E2E-PCI-1', importerCnpj: '40005310000113', importerName: 'Importadora Atlântica' };
  let r = await call('/sav/averbacoes', { method: 'POST', cookie: ck.transportadora, body: { ...pci, kind: 'declaration', docType: 'DI' } });
  assert.equal(r.body.fields.kind, 'sav.errors.carrierOnlyPci');
  r = await call('/sav/averbacoes', { method: 'POST', cookie: ck.transportadora, body: pci });
  assert.equal(r.body.fields.ceNumbers, 'sav.errors.noCe');
  r = await call('/sav/averbacoes', { method: 'POST', cookie: ck.transportadora, body: { ...pci, ceNumbers: ['CE-NAO-EXISTE'] } });
  assert.equal(r.body.fields['ceNumbers.0'], 'sav.errors.ceNotFound');
  const bl = (await db.query(`SELECT d.number, min(u.container_number) AS ctr FROM customs_documents d JOIN customs_document_units u ON u.document_id = d.id
                              WHERE d.doc_type = 'BL' AND container_number_ok(u.container_number) GROUP BY d.number ORDER BY d.number LIMIT 1`)).rows[0];
  r = await call('/sav/averbacoes', { method: 'POST', cookie: ck.transportadora, body: { ...pci, ceNumbers: [bl.number] } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  created.avs.push(r.body.id);
  assert.ok(r.body.containers.includes(bl.ctr), 'contêineres vêm do CE');
  assert.equal(r.body.carrierCnpj?.length, 14, 'a própria transportadora');

  // P05 com a PCI aguardando: pendente de liberação
  const draft = {
    facilityId: STS01, operationTypeId: ops.IMP_FULL, savOperation: 'P05', driverId: CARLOS, vehicleId: RKT,
    items: [{ containerNumber: bl.ctr, customsDocType: 'PCI', customsDocNumber: 'TESTE-E2E-PCI-1' }],
  };
  let chk = await call('/appointments/check', { method: 'POST', cookie: ck.transportadora, body: draft });
  assert.equal(chk.status, 201, JSON.stringify(chk.body));
  assert.ok(chk.body.checks.some((c: any) => c.key === 'sav.pciPending'), JSON.stringify(chk.body.checks));
  const c = await call(`/sav/averbacoes/${r.body.id}/cancel`, { method: 'POST', cookie: ck.transportadora });
  assert.equal(c.body.status, 'cancelled');
  chk = await call('/appointments/check', { method: 'POST', cookie: ck.transportadora, body: draft });
  assert.ok(chk.body.checks.some((x: any) => x.key === 'sav.pciMissing'));
});
