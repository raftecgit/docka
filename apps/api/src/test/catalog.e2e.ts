/**
 * Cadastros genéricos (catálogo) e política de segurança (API).
 */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { CATALOG_KEYS } from '@docka/shared';
import { call, login, STS01 } from './helpers';

const STS02 = 'f1111111-0000-0000-0000-000000000002';
let ana = '';
let carlos = '';
let bruno = '';
const n = `${Date.now()}`.slice(-6);

before(async () => {
  ana = await login('ana@docka.dev', { facilityId: STS01 });
  carlos = await login('carlos@docka.dev');
  bruno = await login('bruno@docka.dev');
});

test('todos os cadastros respondem, com abas e contagens', async () => {
  for (const key of CATALOG_KEYS) {
    const r = await call(`/catalog/${key}?pageSize=5`, { cookie: ana });
    assert.equal(r.status, 200, `${key}: ${JSON.stringify(r.body)}`);
    assert.equal(typeof r.body.counts, 'object');
  }
  const areas = await call(`/catalog/areas?facilityId=${STS01}&tab=maintenance`, { cookie: ana });
  assert.ok(areas.body.items.every((a: any) => a.values.status === 'maintenance' && a.values.facilityId === STS01));
  assert.ok(areas.body.items.every((a: any) => a.labels.facilityId.startsWith('STS01')), 'rótulo da referência');
  const ports = await call('/catalog/ports?q=santos', { cookie: ana });
  assert.ok(ports.body.items.some((p: any) => p.values.unlocode === 'BRSSZ'));
});

test('área: validação, código único por instalação, referência de outro cliente, campo imutável, histórico', async () => {
  const bad = await call('/catalog/areas', { method: 'POST', cookie: ana, lang: 'en', body: { facilityId: STS01, code: 'com espaço', name: '', areaType: 'xx' } });
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.body.fields, { code: 'catalog.codeFormat', name: 'validation.required', areaType: 'validation.required' });

  const code = `GT-${n}`;
  const a = await call('/catalog/areas', { method: 'POST', cookie: ana, body: { facilityId: STS01, code: code.toLowerCase(), name: 'Gate teste', areaType: 'gate_in', lanes: '2' } });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal(a.body.values.code, code, 'código em maiúsculas');
  assert.equal(a.body.values.lanes, 2);
  assert.equal(a.body.values.status, 'available', 'valor padrão');

  const dup = await call('/catalog/areas', { method: 'POST', cookie: ana, body: { facilityId: STS01, code, name: 'Outra', areaType: 'gate_in' } });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.fields.code, 'catalog.duplicate');
  const sameCodeOtherFacility = await call('/catalog/areas', { method: 'POST', cookie: ana, body: { facilityId: STS02, code, name: 'Outra', areaType: 'dock' } });
  assert.equal(sameCodeOtherFacility.status, 201, 'mesmo código em outra instalação pode');

  // a chave estrangeira do banco não olha o cliente: a API confere
  const cross = await call('/catalog/areas', { method: 'POST', cookie: bruno, body: { facilityId: STS01, code: 'X1', name: 'Invasão', areaType: 'dock' } });
  assert.equal(cross.status, 400);
  assert.equal(cross.body.fields.facilityId, 'catalog.invalidRef');
  assert.equal((await call(`/catalog/areas/${a.body.id}`, { cookie: bruno })).status, 404);

  const imm = await call(`/catalog/areas/${a.body.id}`, { method: 'PATCH', cookie: ana, body: { facilityId: STS02 } });
  assert.equal(imm.body.fields.facilityId, 'catalog.immutable');

  const empty = await call(`/catalog/areas/${a.body.id}`, { method: 'PATCH', cookie: ana, body: { status: '' } });
  assert.equal(empty.body.fields.status, 'validation.required', 'campo obrigatório não pode ser apagado na edição');
  const upd = await call(`/catalog/areas/${a.body.id}`, { method: 'PATCH', cookie: ana, body: { status: 'maintenance', statusReason: 'Troca da cancela' } });
  assert.equal(upd.body.values.status, 'maintenance');
  const hist = await call(`/catalog/areas/${a.body.id}/history`, { cookie: ana });
  assert.ok(hist.body.some((h: any) => h.changes.some((c: any) => c.field === 'status' && c.after === 'maintenance')));

  // posição: a área precisa ser da mesma instalação
  const pos = await call('/catalog/storageUnits', { method: 'POST', cookie: ana, body: { facilityId: STS02, areaId: a.body.id, code: `P-${n}`, unitType: 'yard_slot' } });
  assert.equal(pos.body.fields.areaId, 'catalog.invalidRef');
  const opts = await call(`/catalog-options/facility_areas?facilityId=${STS02}`, { cookie: ana });
  assert.ok(opts.body.every((o: any) => !o.label.startsWith(code) || o.id === sameCodeOtherFacility.body.id), 'opções filtradas pela instalação');
});

test('lista de bloqueio: um alvo por vez, vigência e abas', async () => {
  const none = await call('/catalog/blocklist', { method: 'POST', cookie: ana, body: { targetType: 'vehicle', reason: 'Sem alvo', startsAt: new Date().toISOString() } });
  assert.equal(none.body.fields.vehicleId, 'validation.required');
  const vehicle = (await call('/catalog-options/vehicles?q=ABC', { cookie: ana })).body[0];
  const future = new Date(Date.now() + 86400000).toISOString();
  const r = await call('/catalog/blocklist', { method: 'POST', cookie: ana, body: { targetType: 'vehicle', vehicleId: vehicle.id, reason: `Agendado ${n}`, startsAt: future } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.values.targetType, 'vehicle');
  assert.equal(r.body.labels.vehicleId, vehicle.label);
  const sched = await call('/catalog/blocklist?tab=scheduled', { cookie: ana });
  assert.ok(sched.body.items.some((x: any) => x.id === r.body.id));
  assert.ok(sched.body.counts.current >= 1, 'bloqueios do seed em vigor');
  const found = await call(`/catalog/blocklist?tab=all&q=${encodeURIComponent('Sérgio')}`, { cookie: ana });
  assert.ok(found.body.items.some((x: any) => x.labels.driverId?.startsWith('Sérgio')), 'busca pelo nome do motorista bloqueado');
});

test('navio, requisito com versão, catálogos do sistema e permissões', async () => {
  const imo = await call('/catalog/vessels', { method: 'POST', cookie: ana, body: { name: 'TESTE', imoNumber: '9839132' } });
  assert.equal(imo.body.fields.imoNumber, 'validation.imo');
  const ok = await call('/catalog/vessels', { method: 'POST', cookie: ana, body: { name: `NAVIO ${n}`, imoNumber: '', flag: 'br', loaM: '199,5' } });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.values.flag, 'BR');
  assert.equal(ok.body.values.loaM, 199.5, 'aceita vírgula decimal');

  const req = await call('/catalog/requirements', { method: 'POST', cookie: ana, body: { reqType: 'terms', title: `Termo ${n}`, text: 'Versão 1' } });
  assert.equal(req.body.values.version, 1);
  assert.equal(req.body.values.text, 'Versão 1');
  const v2 = await call(`/catalog/requirements/${req.body.id}`, { method: 'PATCH', cookie: ana, body: { text: 'Versão 2' } });
  assert.equal(v2.body.values.version, 2, 'mudar o texto sobe a versão');
  const same = await call(`/catalog/requirements/${req.body.id}`, { method: 'PATCH', cookie: ana, body: { validityDays: 30 } });
  assert.equal(same.body.values.version, 2, 'mudar a validade não');

  assert.equal((await call('/catalog/ports', { method: 'POST', cookie: ana, body: { unlocode: 'XXXXX' } })).status, 403, 'catálogo do sistema: só consulta');
  assert.equal((await call('/catalog/vessels', { cookie: carlos })).status, 200, 'operador consulta');
  assert.equal((await call('/catalog/vessels', { method: 'POST', cookie: carlos, body: { name: 'X' } })).status, 403, 'operador não altera');
  assert.equal((await call('/catalog/areas', { method: 'POST', cookie: carlos, body: {} })).status, 403);
  assert.equal((await call('/catalog/nao-existe', { cookie: ana })).status, 404);
});

test('política de segurança: limites, proteção contra se trancar fora e efeito no login', async () => {
  assert.equal((await call('/security-policy', { cookie: carlos })).status, 403);
  const cur = (await call('/security-policy', { cookie: ana })).body;
  assert.equal(cur.passwordMinLength, 12);
  const { mfaRequired, updatedAt, ...body } = cur;
  void mfaRequired; void updatedAt;

  const idle = await call('/security-policy', { method: 'PUT', cookie: ana, body: { ...body, sessionIdleMinutes: 300, sessionMaxHours: 2 } });
  assert.equal(idle.body.fields.sessionIdleMinutes, 'security.idleOverMax');
  const lock = await call('/security-policy', { method: 'PUT', cookie: ana, body: { ...body, allowedIpRanges: ['10.99.0.0/16'] } });
  assert.equal(lock.body.fields.allowedIpRanges, 'security.lockoutSelf');
  const range = await call('/security-policy', { method: 'PUT', cookie: ana, body: { ...body, passwordMinLength: 4 } });
  assert.equal(range.body.fields.passwordMinLength, 'validation.range');

  const saved = await call('/security-policy', { method: 'PUT', cookie: ana, body: { ...body, passwordMinLength: 14 } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.passwordMinLength, 14);
  assert.equal(saved.body.mfaRequired, false, 'não liga a verificação em duas etapas (ainda não existe)');
  assert.equal((await call('/auth/password-policy', { cookie: ana })).body.minLength, 14, 'a troca de senha já usa a nova regra');
  await call('/security-policy', { method: 'PUT', cookie: ana, body });
  // o outro cliente não é afetado
  assert.equal((await call('/auth/password-policy', { cookie: bruno })).body.minLength, 12);
});
