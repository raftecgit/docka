/**
 * Teste de ponta a ponta do login.
 * O teste de bloqueio precisa destravar a conta de teste depois: defina DATABASE_ADMIN_URL
 * (usuário postgres) para rodá-lo; sem ela, ele é pulado.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { call, cookieOf, login, PASSWORD, STS01, T1, T2 } from './helpers';

test('senha errada e e-mail inexistente dão a mesma resposta', async () => {
  const wrong = await call('/auth/login', { method: 'POST', body: { email: 'carlos@docka.dev', password: 'errada' } });
  const unknown = await call('/auth/login', { method: 'POST', body: { email: 'ninguem@docka.dev', password: 'errada' } });
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.equal(wrong.body.message, 'E-mail ou senha incorretos.');
  assert.equal(unknown.body.message, wrong.body.message);
  // a tentativa errada não pode travar o próximo login certo
  await login('carlos@docka.dev');
});

test('validação do formulário de login, traduzida', async () => {
  const r = await call('/auth/login', { method: 'POST', lang: 'es', body: { email: 'x', password: '' } });
  assert.equal(r.status, 400);
  assert.deepEqual(r.body.fields, { email: 'validation.email', password: 'validation.required' });
  assert.equal(r.body.message, 'Revise los campos marcados.');
});

test('uma só instalação e perfil: entra direto; sem permissão de alterar cadastros', async () => {
  const r = await call('/auth/login', { method: 'POST', body: { email: 'CARLOS@docka.dev', password: PASSWORD } });
  assert.equal(r.status, 200);
  assert.equal(r.body.step, 'done');
  assert.equal(r.body.me.role.code, 'gate_operator');
  assert.equal(r.body.me.facility.code, 'STS01');
  assert.ok(r.body.me.permissions.includes('registry.view'));
  assert.ok(!r.body.me.permissions.includes('registry.manage'));
  assert.ok(!/Max-Age/i.test(r.setCookie!), 'sem "manter conectado": cookie some ao fechar o navegador');
  assert.match(r.setCookie!, /HttpOnly/);

  const cookie = cookieOf(r);
  assert.equal((await call('/companies', { cookie })).status, 200);
  const post = await call('/companies', { method: 'POST', cookie, lang: 'en', body: {} });
  assert.equal(post.status, 403);
  assert.equal(post.body.message, "Your role doesn't allow this action.");
});

test('várias instalações: escolhe antes de usar o sistema', async () => {
  const r = await call('/auth/login', { method: 'POST', body: { email: 'ana@docka.dev', password: PASSWORD, remember: true } });
  assert.equal(r.body.step, 'select');
  assert.equal(r.body.name, 'Ana Ribeiro');
  assert.ok(r.body.options.length >= 2, 'administradora de todas as instalações escolhe entre elas');
  assert.match(r.setCookie!, /Max-Age=\d+/, 'manter conectado: cookie persistente');
  const cookie = cookieOf(r);

  assert.equal((await call('/companies', { cookie })).status, 401, 'sem perfil escolhido não acessa');
  const bad = await call('/auth/select', { method: 'POST', cookie, body: { facilityId: 'f2222222-0000-0000-0000-000000000001', roleId: r.body.options[0].roleId } });
  assert.equal(bad.status, 403, 'não escolhe instalação de outro cliente');

  const opt = r.body.options.find((o: any) => o.facilityId === STS01);
  const s = await call('/auth/select', { method: 'POST', cookie, body: { facilityId: opt.facilityId, roleId: opt.roleId } });
  assert.equal(s.status, 200);
  assert.equal(s.body.facility.code, 'STS01');
  assert.equal(s.body.canSwitch, true);
  assert.ok(s.body.permissions.includes('registry.manage'));
  assert.equal((await call('/companies', { cookie })).status, 200);
});

test('mesmo e-mail em dois clientes: pergunta qual', async () => {
  const r = await call('/auth/login', { method: 'POST', body: { email: 'multi@docka.dev', password: PASSWORD } });
  assert.equal(r.body.step, 'tenant');
  assert.deepEqual(r.body.tenants.map((t: any) => t.id).sort(), [T1, T2].sort());
  assert.equal(r.setCookie, null, 'nenhuma sessão antes de escolher');
  const r2 = await call('/auth/login', { method: 'POST', body: { email: 'multi@docka.dev', password: PASSWORD, tenantId: T2 } });
  assert.equal(r2.body.step, 'done');
  assert.equal(r2.body.me.tenant.id, T2);
});

test('sair encerra a sessão no servidor', async () => {
  const cookie = await login('bruno@docka.dev');
  assert.equal((await call('/auth/me', { cookie })).status, 200);
  const out = await call('/auth/logout', { method: 'POST', cookie });
  assert.equal(out.status, 204);
  assert.match(out.setCookie!, /Max-Age=0/);
  assert.equal((await call('/auth/me', { cookie })).status, 401, 'o cookie antigo não vale mais');
});

test('idioma preferido fica gravado no usuário', async () => {
  const cookie = await login('bruno@docka.dev');
  assert.equal((await call('/auth/me/locale', { method: 'PATCH', cookie, body: { locale: 'en' } })).status, 204);
  assert.equal((await call('/auth/me', { cookie })).body.user.locale, 'en');
  await call('/auth/me/locale', { method: 'PATCH', cookie, body: { locale: 'es' } });
});

test('bloqueio após 5 tentativas erradas', { skip: !process.env.DATABASE_ADMIN_URL && 'defina DATABASE_ADMIN_URL' }, async () => {
  const db = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await db.connect();
  const unlock = () => db.query(`UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE email = 'bloqueio@docka.dev'`);
  try {
    await unlock();
    const tries = [];
    for (let i = 0; i < 5; i++) {
      tries.push(await call('/auth/login', { method: 'POST', body: { email: 'bloqueio@docka.dev', password: 'errada' } }));
    }
    assert.deepEqual(tries.map((t) => t.status), [401, 401, 401, 401, 423]);
    assert.equal(tries[2].body.message, 'E-mail ou senha incorretos. 2 tentativas restantes antes do bloqueio.');
    assert.equal(tries[3].body.message, 'E-mail ou senha incorretos. 1 tentativa restante antes do bloqueio.');
    assert.equal(tries[4].body.code, 'login.locked.retry');

    const right = await call('/auth/login', { method: 'POST', body: { email: 'bloqueio@docka.dev', password: PASSWORD } });
    assert.equal(right.status, 423, 'nem a senha certa entra durante o bloqueio');

    const alert = await db.query(`SELECT 1 FROM security_alerts a JOIN users u ON u.id = a.user_id
                                   WHERE u.email = 'bloqueio@docka.dev' AND a.alert_type = 'account_locked'`);
    assert.ok(alert.rowCount! > 0, 'alerta de segurança registrado');
  } finally {
    await unlock();
    await db.end();
  }
});
