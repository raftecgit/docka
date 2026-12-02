/** Portal da transportadora: visão do dia, motoristas e veículos, sempre limitados à empresa do usuário. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { isValidCnh } from '@docka/shared';
import { call, login, PDF, STS01, upload, validCpf, validPlate } from './helpers';

let carrier = '';
let ana = '';
let alfaId = '';
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const inDays = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const cnh = (): string => {
  for (;;) {
    const v = Array.from({ length: 11 }, () => Math.floor(Math.random() * 10)).join('');
    if (isValidCnh(v)) return v;
  }
};
const post = (path: string, body: unknown) => call(path, { method: 'POST', cookie: carrier, body });

before(async () => {
  carrier = await login('transportadora@docka.dev');
  ana = await login('ana@docka.dev', { facilityId: STS01 });
  alfaId = (await call('/companies/options?type=trucking', { cookie: ana })).body.find((o: any) => o.name === 'Transportadora Alfa').id;
});

test('portal: sessão da transportadora e visão do dia', async () => {
  const me = await call('/auth/me', { cookie: carrier });
  assert.equal(me.body.role.code, 'carrier_admin');
  assert.ok(me.body.permissions.includes('carrier.portal'));
  const r = await call(`/portal?facilityId=${STS01}&date=${today}`, { cookie: carrier });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.company.name, 'Rodolog Sul');
  assert.equal(r.body.days.length, 7);
  assert.ok(r.body.attention.driversPending >= 1, 'Diego Martins em análise');
  assert.ok(r.body.attention.vehiclesExpiring >= 1, 'CRLV do RDL3F21 vencendo');
  // a lista do dia é só da Rodolog: confere contra a lista de agendamentos (que já é limitada à empresa)
  const list = await call(`/appointments?facilityId=${STS01}&date=${today}&pageSize=100`, { cookie: carrier });
  assert.equal(list.status, 200);
  assert.ok(list.body.items.every((a: any) => a.companyName === 'Rodolog Sul'));
  assert.equal((await call(`/portal?facilityId=${STS01}&date=${today}`, { cookie: ana })).status, 403, 'operador do terminal não usa o portal');
  assert.equal((await call(`/portal?facilityId=x&date=${today}`, { cookie: carrier })).status, 400);
});

test('portal: motoristas só da própria empresa', async () => {
  const r = await call('/portal/drivers', { cookie: carrier });
  assert.equal(r.status, 200);
  const names = r.body.items.map((d: any) => d.fullName);
  assert.ok(names.includes('Diego Martins'));
  assert.ok(r.body.items.every((d: any) => d.companies.every((c: any) => c.name === 'Rodolog Sul')), 'só o vínculo da própria empresa');
  // motorista de outra transportadora: não abre, não recebe documento
  const all = (await call('/drivers?pageSize=100', { cookie: ana })).body.items;
  const other = all.find((d: any) => d.companies.length && d.companies.every((c: any) => c.name !== 'Rodolog Sul'));
  assert.ok(other, 'há motorista de outra transportadora');
  assert.equal((await call(`/portal/drivers/${other.id}`, { cookie: carrier })).status, 404);
  assert.equal((await upload(`/portal/drivers/${other.id}/documents`, carrier, { docType: 'cnh' }, { name: 'cnh.pdf', type: 'application/pdf', bytes: PDF })).status, 404);
  // o cadastro normal (do terminal) continua fechado para a transportadora
  assert.equal((await call('/drivers', { cookie: carrier })).status, 403);
});

test('portal: cadastro de motorista fica em análise e vincula só à própria empresa', async () => {
  const bad = await post('/portal/drivers', { fullName: 'X', cpf: '123', phone: '1', cnhNumber: '1', cnhCategory: 'E', cnhExpiresOn: 'x' });
  assert.equal(bad.status, 400);
  const c = await post('/portal/drivers', {
    fullName: 'Motorista Portal Teste',
    cpf: validCpf(),
    phone: '(13) 99888-1234',
    cnhNumber: cnh(),
    cnhCategory: 'E',
    cnhExpiresOn: inDays(400),
    status: 'blocked',
    companyIds: [alfaId],
  });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.equal(c.body.linked, false);
  assert.equal(c.body.identityStatus, 'pending');
  assert.equal(c.body.status, 'active', 'a transportadora não escolhe a situação');
  assert.deepEqual(c.body.companies.map((x: any) => x.name), ['Rodolog Sul']);
  const staff = await call(`/drivers/${c.body.id}`, { cookie: ana });
  assert.deepEqual(staff.body.companies.map((x: any) => x.name), ['Rodolog Sul'], 'companyIds de outra empresa ignorado');
  const doc = await upload(`/portal/drivers/${c.body.id}/documents`, carrier, { docType: 'cnh', expiresOn: inDays(400) }, { name: 'cnh.pdf', type: 'application/pdf', bytes: PDF });
  assert.equal(doc.status, 201, JSON.stringify(doc.body));
  assert.equal(doc.body.documents[0].reviewStatus, 'pending');
  const file = await fetch(`${process.env.API_URL ?? 'http://localhost:3001/api'}/portal/drivers/${c.body.id}/documents/${doc.body.documents[0].id}/file`, { headers: { Cookie: carrier } });
  assert.equal(file.status, 200);
  // mesmo CPF de um motorista que já existe no terminal: só cria o vínculo
  const paulo = (await call('/drivers?q=Paulo%20Lima', { cookie: ana })).body.items[0];
  const again = await post('/portal/drivers', { fullName: 'Paulo Lima', cpf: paulo.cpf, phone: '(13) 99709-3309', cnhNumber: cnh(), cnhCategory: 'E', cnhExpiresOn: inDays(300) });
  assert.equal(again.status, 201, JSON.stringify(again.body));
  assert.equal(again.body.linked, true);
  assert.equal(again.body.id, paulo.id);
  assert.deepEqual(again.body.companies.map((x: any) => x.name), ['Rodolog Sul'], 'não mostra os outros vínculos');
  assert.equal(again.body.cnhNumber, paulo.cnhNumber, 'os dados do cadastro do terminal não mudam');
});

test('portal: veículos e certificados só da própria empresa', async () => {
  const r = await call('/portal/vehicles', { cookie: carrier });
  assert.equal(r.status, 200);
  assert.ok(r.body.items.some((v: any) => v.plate === 'RDL3F21'));
  assert.ok(r.body.items.every((v: any) => v.companyName === 'Rodolog Sul'));
  const plate = validPlate();
  const c = await post('/portal/vehicles', { kind: 'vehicle', plate, type: 'tractor', companyId: alfaId, status: 'blocked' });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.equal(c.body.companyName, 'Rodolog Sul', 'empresa forçada');
  assert.equal(c.body.status, 'active');
  const dup = await post('/portal/vehicles', { kind: 'vehicle', plate, type: 'tractor' });
  assert.equal(dup.status, 409);
  const cert = await upload(`/portal/vehicles/${c.body.id}/certificates`, carrier, { certType: 'CRLV', number: '2026/000123', validUntil: inDays(200) }, { name: 'crlv.pdf', type: 'application/pdf', bytes: PDF });
  assert.equal(cert.status, 201, JSON.stringify(cert.body));
  assert.equal(cert.body.certificates.length, 1);
  const alfa = (await call(`/vehicles?companyId=${alfaId}`, { cookie: ana })).body.items[0];
  assert.equal((await call(`/portal/vehicles/${alfa.id}`, { cookie: carrier })).status, 404);
  assert.equal((await upload(`/portal/vehicles/${alfa.id}/certificates`, carrier, { certType: 'CRLV', validUntil: inDays(100) })).status, 404);
  assert.equal((await call('/vehicles', { cookie: carrier })).status, 403);
});
