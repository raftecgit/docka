/**
 * Usuários, perfis, instalações e troca de senha (API).
 */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, cookieOf, login, STS01 } from './helpers';

let ana = '';
let bruno = '';
const stamp = `${Date.now()}`.slice(-7);
const NEW_PASS = `Nova@Senha${stamp}`;

before(async () => {
  ana = await login('ana@docka.dev', { facilityId: STS01 });
  bruno = await login('bruno@docka.dev');
});

/** Primeiro acesso: entra com a temporária, troca e escolhe a instalação/perfil. */
async function firstLogin(email: string, temp: string, newPassword = NEW_PASS): Promise<string> {
  const r1 = await call('/auth/login', { method: 'POST', body: { email, password: temp } });
  assert.equal(r1.body.step, 'password');
  const r2 = await call('/auth/login', { method: 'POST', body: { email, password: temp, newPassword } });
  assert.equal(r2.status, 200, JSON.stringify(r2.body));
  const cookie = cookieOf(r2);
  if (r2.body.step === 'select') {
    const o = r2.body.options[0];
    await call('/auth/select', { method: 'POST', cookie, body: { facilityId: o.facilityId, roleId: o.roleId } });
  }
  return cookie;
}

test('criar usuário: senha temporária, troca obrigatória no 1º acesso e política de senha', async () => {
  const roles = (await call('/roles', { cookie: ana })).body;
  const gate = roles.find((r: any) => r.code === 'gate_operator');
  const email = `Novo.${stamp}@Docka.dev`;
  const r = await call('/users', {
    method: 'POST', cookie: ana,
    body: { name: 'Fernanda Teste', email, locale: 'es', roles: [{ roleId: gate.id, facilityId: STS01 }] },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.email, email.toLowerCase(), 'e-mail guardado em minúsculas');
  assert.equal(r.body.mustChangePassword, true);
  assert.match(r.body.temporaryPassword, /^.{14,}$/);
  const temp = r.body.temporaryPassword;

  const dup = await call('/users', { method: 'POST', cookie: ana, body: { name: 'Outra', email: email.toUpperCase() } });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.fields.email, 'users.duplicate');

  // a temporária não dá sessão: pede troca e mostra a política
  const step = await call('/auth/login', { method: 'POST', body: { email, password: temp } });
  assert.equal(step.body.step, 'password');
  assert.equal(step.body.reason, 'first');
  assert.equal(step.body.policy.minLength, 12);
  assert.equal(step.setCookie, null);

  const weak = await call('/auth/login', { method: 'POST', lang: 'es', body: { email, password: temp, newPassword: 'curta' } });
  assert.equal(weak.status, 400);
  assert.equal(weak.body.code, 'login.reset.weak');
  const same = await call('/auth/login', { method: 'POST', body: { email, password: temp, newPassword: temp } });
  assert.equal(same.body.code, 'login.reset.reused', 'não pode repetir a temporária');

  const cookie = await firstLogin(email, temp);
  const me = await call('/auth/me', { cookie });
  assert.equal(me.body.role.code, 'gate_operator');
  assert.equal((await call('/auth/login', { method: 'POST', body: { email, password: temp } })).status, 401, 'temporária não vale mais');

  // troca pelo próprio usuário
  const wrong = await call('/auth/password', { method: 'POST', cookie, body: { currentPassword: 'x', newPassword: 'Outra@Senha123' } });
  assert.equal(wrong.body.fields.currentPassword, 'login.reset.wrongCurrent');
  const reused = await call('/auth/password', { method: 'POST', cookie, body: { currentPassword: NEW_PASS, newPassword: NEW_PASS } });
  assert.equal(reused.body.code, 'login.reset.reused');
  const ok = await call('/auth/password', { method: 'POST', cookie, body: { currentPassword: NEW_PASS, newPassword: `Troca#${stamp}Ok` } });
  assert.equal(ok.status, 204);
  assert.equal((await call('/auth/me', { cookie })).status, 200, 'a sessão atual continua');

  // redefinir pelo administrador: nova temporária, sessões encerradas
  const reset = await call(`/users/${r.body.id}/reset-password`, { method: 'POST', cookie: ana });
  assert.match(reset.body.temporaryPassword, /^.{14,}$/);
  assert.equal((await call('/auth/me', { cookie })).status, 401, 'sessão encerrada após redefinir');

  // desativar: não entra mais
  const off = await call(`/users/${r.body.id}`, { method: 'PATCH', cookie: ana, body: { status: 'disabled' } });
  assert.equal(off.body.status, 'disabled');
  const blocked = await call('/auth/login', { method: 'POST', body: { email, password: reset.body.temporaryPassword } });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.code, 'login.disabled');

  const hist = await call(`/users/${r.body.id}/history`, { cookie: ana });
  assert.ok(hist.body.some((h: any) => h.entity === 'role'), 'histórico mostra perfis');
  assert.ok(hist.body.some((h: any) => h.changes.some((c: any) => c.field === 'status' && c.after === 'disabled')));
});

test('ninguém concede o que não tem (escalada de privilégio)', async () => {
  // perfil próprio "Gestor de cadastros": administra usuários e vê cadastros, nada mais
  const role = await call('/roles', { method: 'POST', cookie: ana, body: { name: `Gestor de cadastros ${stamp}`, permissions: ['users.manage', 'registry.view'] } });
  assert.equal(role.status, 201, JSON.stringify(role.body));
  assert.equal(role.body.isSystem, false);
  assert.match(role.body.code, /^custom_gestor_de_cadastros/);

  const u = await call('/users', { method: 'POST', cookie: ana, body: { name: 'Gestor Limitado', email: `gestor.${stamp}@docka.dev`, roles: [{ roleId: role.body.id, facilityId: null }] } });
  const gestor = await firstLogin(`gestor.${stamp}@docka.dev`, u.body.temporaryPassword);

  const roles = (await call('/roles', { cookie: gestor })).body;
  const admin = roles.find((r: any) => r.code === 'admin');
  const carrier = roles.find((r: any) => r.code === 'carrier_admin');
  const target = await call('/users', { method: 'POST', cookie: gestor, body: { name: 'Alvo', email: `alvo.${stamp}@docka.dev` } });
  assert.equal(target.status, 201);

  const esc = await call(`/users/${target.body.id}/roles`, { method: 'PUT', cookie: gestor, lang: 'en', body: { roles: [{ roleId: admin.id, facilityId: null }] } });
  assert.equal(esc.status, 403);
  assert.equal(esc.body.code, 'users.escalation');
  assert.equal(esc.body.message, "You can't grant permissions your own role doesn't have.");

  const esc2 = await call('/roles', { method: 'POST', cookie: gestor, body: { name: `Super ${stamp}`, permissions: ['audit.view'] } });
  assert.equal(esc2.status, 403, 'nem criando perfil');
  const esc3 = await call(`/roles/${role.body.id}`, { method: 'PATCH', cookie: gestor, body: { permissions: ['users.manage', 'registry.view', 'security.manage'] } });
  assert.equal(esc3.status, 403, 'nem editando o próprio perfil');

  // transportadora – gestor também agenda: o gestor limitado não tem isso, a administradora tem
  const alfa = (await call('/companies/options?type=trucking', { cookie: ana })).body[0];
  const ext = await call(`/users/${target.body.id}`, { method: 'PATCH', cookie: gestor, body: { userType: 'carrier', companyId: alfa.id } });
  assert.equal(ext.status, 200, JSON.stringify(ext.body));
  const noCarrier = await call(`/users/${target.body.id}/roles`, { method: 'PUT', cookie: gestor, body: { roles: [{ roleId: carrier.id, facilityId: STS01 }] } });
  assert.equal(noCarrier.status, 403);
  const ok = await call(`/users/${target.body.id}/roles`, { method: 'PUT', cookie: ana, body: { roles: [{ roleId: carrier.id, facilityId: STS01 }] } });
  assert.equal(ok.status, 200, 'portal da transportadora é acesso externo: o admin concede mesmo sem ter a permissão do portal');
  const noCompany = await call(`/users/${target.body.id}`, { method: 'PATCH', cookie: ana, body: { companyId: '' } });
  assert.equal(noCompany.body.fields.companyId, 'users.companyRequired');

  // não mexe em si mesmo
  const me = (await call('/auth/me', { cookie: gestor })).body.user.id;
  assert.equal((await call(`/users/${me}/roles`, { method: 'PUT', cookie: gestor, body: { roles: [] } })).body.code, 'users.cannotChangeOwnRoles');
  assert.equal((await call(`/users/${me}`, { method: 'PATCH', cookie: gestor, body: { status: 'disabled' } })).body.code, 'users.cannotDisableSelf');

  // perfil em uso não é excluído; perfil do sistema não é alterado
  assert.equal((await call(`/roles/${role.body.id}`, { method: 'DELETE', cookie: ana })).status, 409);
  const sys = await call(`/roles/${admin.id}`, { method: 'PATCH', cookie: ana, body: { name: 'Hack' } });
  assert.equal(sys.status, 403);
  assert.equal(sys.body.code, 'roles.systemReadOnly');
  const tmp = await call('/roles', { method: 'POST', cookie: ana, body: { name: `Descartável ${stamp}`, permissions: ['dashboard.view'] } });
  assert.equal((await call(`/roles/${tmp.body.id}`, { method: 'DELETE', cookie: ana })).status, 204);
  const bad = await call('/roles', { method: 'POST', cookie: ana, body: { name: `Inválido ${stamp}`, permissions: ['nao.existe'] } });
  assert.equal(bad.body.fields.permissions, 'roles.invalidPermission');
});

test('cliente vê só os próprios usuários e perfis', async () => {
  const anaUsers = (await call('/users?filter=all', { cookie: ana })).body.items;
  const someone = anaUsers[0];
  assert.equal((await call(`/users/${someone.id}`, { cookie: bruno })).status, 404);
  assert.ok((await call('/users?filter=all', { cookie: bruno })).body.items.every((u: any) => !anaUsers.some((x: any) => x.id === u.id)));
  const brunoRoles = (await call('/roles', { cookie: bruno })).body;
  assert.ok(brunoRoles.every((r: any) => r.isSystem), 'perfis próprios do outro cliente não aparecem');
  assert.equal((await call('/users', { cookie: await login('carlos@docka.dev') })).status, 403, 'operador não administra usuários');
});

test('instalações: cadastro, código único e uso na escolha de perfil', async () => {
  const code = `T${stamp.slice(-5)}`;
  const f = await call('/facilities', { method: 'POST', cookie: ana, body: { code: code.toLowerCase(), name: 'Pátio Regulador Cubatão', facilityType: 'container_depot', timezone: 'America/Sao_Paulo' } });
  assert.equal(f.status, 201, JSON.stringify(f.body));
  assert.equal(f.body.code, code, 'código em maiúsculas');
  const dup = await call('/facilities', { method: 'POST', cookie: ana, body: { code, name: 'Outra', facilityType: 'container_depot' } });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.fields.code, 'facilities.duplicate');
  const bad = await call('/facilities', { method: 'POST', cookie: ana, body: { code: 'COM ESPAÇO', name: 'X', facilityType: 'container_depot' } });
  assert.equal(bad.body.fields.code, 'facilities.codeFormat');

  // administradora com perfil em "todas as instalações" já pode escolher a nova
  const r = await call('/auth/login', { method: 'POST', body: { email: 'ana@docka.dev', password: 'Docka@2026!' } });
  assert.ok(r.body.options.some((o: any) => o.facilityCode === code));

  const off = await call(`/facilities/${f.body.id}`, { method: 'PATCH', cookie: ana, body: { active: false } });
  assert.equal(off.body.active, false);
  const r2 = await call('/auth/login', { method: 'POST', body: { email: 'ana@docka.dev', password: 'Docka@2026!' } });
  assert.ok(!r2.body.options.some((o: any) => o.facilityCode === code), 'fora de operação não aparece na entrada');
  assert.equal((await call('/facilities', { method: 'POST', cookie: await login('carlos@docka.dev'), body: { code: 'X1', name: 'X', facilityType: 'container_depot' } })).status, 403);
});
