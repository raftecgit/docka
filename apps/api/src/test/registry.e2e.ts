/**
 * Motoristas, veículos e logs (API).
 */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { isValidCnh } from '@docka/shared';
import { call, login, PDF, STS01, upload, validCpf, validPlate } from './helpers';

let ana = '';
let carlos = '';
let bruno = '';
let alfaId = '';

const cnh = (): string => {
  for (;;) {
    const v = Array.from({ length: 11 }, () => Math.floor(Math.random() * 10)).join('');
    if (isValidCnh(v)) return v;
  }
};
const inDays = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

before(async () => {
  ana = await login('ana@docka.dev', { facilityId: STS01 });
  carlos = await login('carlos@docka.dev');
  bruno = await login('bruno@docka.dev');
  const opts = await call('/companies/options?type=trucking', { cookie: ana });
  alfaId = opts.body.find((o: any) => o.name === 'Transportadora Alfa').id;
});

test('motorista: validações de CPF, CNH e telefone, traduzidas', async () => {
  const r = await call('/drivers', {
    method: 'POST', cookie: ana, lang: 'es',
    body: { fullName: 'Teste', cpf: '11111111111', phone: '12', cnhNumber: '11122233344', cnhCategory: 'E', cnhExpiresOn: inDays(100) },
  });
  assert.equal(r.status, 400);
  assert.deepEqual(r.body.fields, { phone: 'validation.phone', cpf: 'validation.cpf', cnhNumber: 'validation.cnh' });
});

test('motorista: cadastro, transportadora, documento, revisão e aprovação', async () => {
  const cpf = validCpf();
  const created = await call('/drivers', {
    method: 'POST', cookie: ana,
    body: { fullName: 'José Carlos Teste', cpf, phone: '(13) 99999-1234', cnhNumber: cnh(), cnhCategory: 'E', cnhExpiresOn: inDays(365), companyIds: [alfaId] },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.id;
  assert.equal(created.body.identityStatus, 'pending');
  assert.equal(created.body.idDocumentNumber, cpf, 'brasileiro: o CPF é o documento');
  assert.deepEqual(created.body.companies.map((c: any) => c.id), [alfaId]);

  const dup = await call('/drivers', { method: 'POST', cookie: ana, body: { fullName: 'Outro', cpf, phone: '13999991234', cnhNumber: cnh(), cnhCategory: 'E', cnhExpiresOn: inDays(10) } });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.fields.cpf, 'drivers.duplicate');

  // aprovar sem CNH aprovada: recusa com explicação
  const early = await call(`/drivers/${id}/approve`, { method: 'POST', cookie: ana });
  assert.equal(early.status, 409);
  assert.equal(early.body.code, 'drivers.needsApprovedLicense');

  // arquivo que não é PDF/imagem é recusado pelo conteúdo, não pelo nome
  const fake = await upload(`/drivers/${id}/documents`, ana, { docType: 'cnh' }, { name: 'cnh.pdf', type: 'application/pdf', bytes: new TextEncoder().encode('MZ executável') });
  assert.equal(fake.status, 415);
  assert.equal(fake.body.code, 'files.badType');

  const up1 = await upload(`/drivers/${id}/documents`, ana, { docType: 'cnh', expiresOn: inDays(365) }, { name: 'CNH frente.pdf', type: 'application/pdf', bytes: PDF });
  assert.equal(up1.status, 201, JSON.stringify(up1.body));
  const doc1 = up1.body.documents[0];
  assert.equal(doc1.reviewStatus, 'pending');
  assert.equal(doc1.fileName, 'CNH frente.pdf');

  // reenvio substitui o anterior
  const up2 = await upload(`/drivers/${id}/documents`, ana, { docType: 'cnh' }, { name: 'CNH nova.pdf', type: 'application/pdf', bytes: PDF });
  const current = up2.body.documents.filter((d: any) => d.current);
  assert.equal(current.length, 1);
  assert.equal(current[0].fileName, 'CNH nova.pdf');
  const old = await call(`/drivers/${id}/documents/${doc1.id}/review`, { method: 'POST', cookie: ana, body: { decision: 'approve' } });
  assert.equal(old.status, 409, 'não revisa documento substituído');

  // arquivo só sai para quem tem sessão do mesmo cliente
  const file = await fetch(`${process.env.API_URL ?? 'http://localhost:3001/api'}/drivers/${id}/documents/${current[0].id}/file`, { headers: { Cookie: ana } });
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'application/pdf');
  assert.equal(file.headers.get('x-content-type-options'), 'nosniff');
  assert.ok((await file.text()).startsWith('%PDF'));
  assert.equal((await call(`/drivers/${id}/documents/${current[0].id}/file`, { cookie: bruno })).status, 404, 'outro cliente não baixa');

  // operador de gate não aprova
  assert.equal((await call(`/drivers/${id}/documents/${current[0].id}/review`, { method: 'POST', cookie: carlos, body: { decision: 'approve' } })).status, 403);

  // reprovar exige motivo; reprovação da CNH reprova o motorista
  const noReason = await call(`/drivers/${id}/documents/${current[0].id}/review`, { method: 'POST', cookie: ana, body: { decision: 'reject' } });
  assert.equal(noReason.status, 400);
  const rej = await call(`/drivers/${id}/documents/${current[0].id}/review`, { method: 'POST', cookie: ana, body: { decision: 'reject', reason: 'illegible', note: 'Foto tremida' } });
  assert.equal(rej.body.identityStatus, 'rejected');
  assert.equal(rej.body.documents.find((d: any) => d.current).rejectionReason, 'illegible');

  const up3 = await upload(`/drivers/${id}/documents`, ana, { docType: 'cnh' }, { name: 'CNH legível.pdf', type: 'application/pdf', bytes: PDF });
  assert.equal(up3.body.identityStatus, 'pending', 'novo envio volta para análise');
  const doc3 = up3.body.documents.find((d: any) => d.current);
  await call(`/drivers/${id}/documents/${doc3.id}/review`, { method: 'POST', cookie: ana, body: { decision: 'approve' } });
  const ok = await call(`/drivers/${id}/approve`, { method: 'POST', cookie: ana });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.identityStatus, 'verified');
  assert.equal(ok.body.approvedByName, 'Ana Ribeiro');

  // mudar a categoria da CNH devolve para análise
  const changed = await call(`/drivers/${id}`, { method: 'PATCH', cookie: ana, body: { cnhCategory: 'D' } });
  assert.equal(changed.body.identityStatus, 'pending');

  const hist = await call(`/drivers/${id}/history`, { cookie: ana });
  assert.ok(hist.body.some((h: any) => h.entity === 'document' && h.changes.some((c: any) => c.field === 'reviewStatus' && c.after === 'rejected')));
  assert.ok(hist.body.some((h: any) => h.entity === 'driver' && h.changes.some((c: any) => c.field === 'cnhCategory')));

  // filtros e busca
  const pend = await call('/drivers?filter=pending&q=jose%20carlos', { cookie: ana });
  assert.ok(pend.body.items.some((d: any) => d.id === id));
  const byCpf = await call(`/drivers?q=${cpf.slice(0, 6)}`, { cookie: ana });
  assert.ok(byCpf.body.items.some((d: any) => d.id === id));
  const byCompany = await call(`/drivers?companyId=${alfaId}`, { cookie: ana });
  assert.ok(byCompany.body.items.every((d: any) => d.companies.some((c: any) => c.id === alfaId)));

  // isolamento
  assert.equal((await call(`/drivers/${id}`, { cookie: bruno })).status, 404);
  assert.ok((await call('/drivers?filter=all', { cookie: bruno })).body.items.every((d: any) => d.id !== id));
});

test('motorista estrangeiro: documento do país, sem CPF', async () => {
  const r = await call('/drivers', {
    method: 'POST', cookie: ana,
    body: { fullName: 'Juan Pérez', nationality: 'UY', idDocumentType: 'CI', idDocumentNumber: `${Date.now()}`.slice(-8), licenseCountry: 'UY',
      phone: '+598 99 123 456', cnhNumber: 'UY-1234567', cnhCategory: 'E', cnhExpiresOn: inDays(500), locale: 'es' },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.cpf, null);
  assert.equal(r.body.idDocumentType, 'CI');
});

test('veículo: placa, RENAVAM, tipo, certificados e bloqueio', async () => {
  const bad = await call('/vehicles', { method: 'POST', cookie: ana, lang: 'en', body: { kind: 'vehicle', plate: 'AB-123', type: 'sider', renavam: '123' } });
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.body.fields, { plate: 'validation.plate', renavam: 'validation.renavam' });
  const badType = await call('/vehicles', { method: 'POST', cookie: ana, body: { kind: 'vehicle', plate: validPlate(), type: 'sider' } });
  assert.deepEqual(badType.body.fields, { type: 'validation.required' }, 'cavalo não pode ter tipo de carreta');

  const plate = validPlate();
  const v = await call('/vehicles', { method: 'POST', cookie: ana, body: { kind: 'vehicle', plate: plate.toLowerCase().replace(/^(...)/, '$1-'), type: 'tractor', renavam: '00639884962', companyId: alfaId } });
  assert.equal(v.status, 201, JSON.stringify(v.body));
  assert.equal(v.body.plate, plate, 'placa normalizada');
  assert.equal(v.body.companyName, 'Transportadora Alfa');

  const dup = await call('/vehicles', { method: 'POST', cookie: ana, body: { kind: 'vehicle', plate, type: 'truck' } });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.fields.plate, 'vehicles.duplicate');

  const c1 = await upload(`/vehicles/${v.body.id}/certificates`, ana, { certType: 'CRLV', number: '2026/1', validUntil: inDays(10) }, { name: 'crlv.pdf', type: 'application/pdf', bytes: PDF });
  assert.equal(c1.status, 201, JSON.stringify(c1.body));
  await upload(`/vehicles/${v.body.id}/certificates`, ana, { certType: 'ANTT', validUntil: inDays(200) });
  const det = await call(`/vehicles/${v.body.id}`, { cookie: ana });
  assert.equal(det.body.certificates.length, 2);
  assert.equal(det.body.nextExpiry.certType, 'CRLV', 'alerta mostra o que vence primeiro');
  const exp = await call(`/vehicles?filter=expiring&q=${plate}`, { cookie: ana });
  assert.equal(exp.body.items.length, 1);

  const blocked = await call(`/vehicles/${v.body.id}`, { method: 'PATCH', cookie: ana, body: { status: 'blocked' } });
  assert.equal(blocked.body.status, 'blocked');
  assert.equal((await call(`/vehicles/${v.body.id}`, { method: 'PATCH', cookie: ana, body: { type: 'sider' } })).status, 400, 'cavalo não vira carreta');

  const t = await call('/vehicles', { method: 'POST', cookie: ana, body: { kind: 'trailer', plate: validPlate(), type: 'chassis_40', companyId: alfaId } });
  assert.equal(t.status, 201);
  assert.equal(t.body.kind, 'trailer');
  const onlyTrailers = await call('/vehicles?kind=trailer&filter=all', { cookie: ana });
  assert.ok(onlyTrailers.body.items.every((i: any) => i.kind === 'trailer'));

  const hist = await call(`/vehicles/${v.body.id}/history`, { cookie: ana });
  assert.ok(hist.body.some((h: any) => h.entity === 'certificate'));
  assert.ok(hist.body.some((h: any) => h.changes.some((c: any) => c.field === 'status' && c.after === 'blocked')));

  assert.equal((await call(`/vehicles/${v.body.id}`, { cookie: bruno })).status, 404);
  assert.equal((await call('/vehicles', { method: 'POST', cookie: carlos, body: { kind: 'vehicle', plate: validPlate(), type: 'truck' } })).status, 403);
});

test('logs: acessos, sessões, alterações e alertas — só para quem tem permissão', async () => {
  assert.equal((await call('/logs/access', { cookie: carlos })).status, 403, 'operador de gate não vê logs');

  const acc = await call('/logs/access?period=today', { cookie: ana });
  assert.equal(acc.status, 200);
  assert.ok(acc.body.items.some((i: any) => i.email === 'ana@docka.dev' && i.result === 'success'));
  assert.ok(acc.body.items.every((i: any) => i.email !== 'bruno@docka.dev'), 'não mostra acessos de outro cliente');
  assert.ok(acc.body.items.every((i: any) => i.result !== 'unknown_user'), 'e-mails inexistentes não aparecem para o cliente');

  const failures = await call('/logs/access?period=7d&result=failures', { cookie: ana });
  assert.ok(failures.body.items.every((i: any) => i.result !== 'success'));

  const csv = await fetch(`${process.env.API_URL ?? 'http://localhost:3001/api'}/logs/access?period=today&format=csv`, { headers: { Cookie: ana } });
  assert.match(csv.headers.get('content-type')!, /text\/csv/);
  assert.match(await csv.text(), /data_hora;usuario;email;resultado;ip;navegador/);

  const sess = await call('/logs/sessions', { cookie: ana });
  const mine = sess.body.find((s: any) => s.current);
  assert.ok(mine, 'marca a própria sessão');
  assert.equal((await call(`/logs/sessions/${mine.id}/revoke`, { method: 'POST', cookie: ana })).status, 409);

  const victim = await login('carlos@docka.dev');
  const list = await call('/logs/sessions', { cookie: ana });
  const target = list.body.find((s: any) => s.email === 'carlos@docka.dev' && !s.current);
  assert.equal((await call(`/logs/sessions/${target.id}/revoke`, { method: 'POST', cookie: ana })).status, 204);
  assert.ok([200, 401].includes((await call('/auth/me', { cookie: victim })).status));
  const others = (await call('/logs/sessions', { cookie: ana })).body.map((s: any) => s.id);
  assert.ok(!others.includes(target.id), 'sessão encerrada some da lista');

  const ch = await call('/logs/changes?period=today&entity=drivers', { cookie: ana });
  assert.ok(ch.body.items.length > 0);
  assert.ok(ch.body.items.every((i: any) => i.entityType === 'drivers'));
  assert.ok(ch.body.items.some((i: any) => i.label === 'José Carlos Teste'));

  const al = await call('/logs/alerts?status=all', { cookie: ana });
  assert.equal(al.status, 200);
  assert.ok(Array.isArray(al.body));
});
