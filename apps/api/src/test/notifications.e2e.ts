/**
 * Notificações (sininho, preferências, caixa de saída) e autoatendimento (esqueci minha senha, convite,
 * usuários do portal). Os testes rodam sem SMTP: os e-mails ficam "retidos" na caixa de saída,
 * e o link de acesso é lido de lá, como faria quem apresenta a demonstração.
 */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, login, PASSWORD, STS01, T1 } from './helpers';

let ana = '';
let carrier = '';
let carlos = '';
const NEW_PWD = 'Nova#Senha2026x';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const unique = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;

/** Espera a fila processar (o envio roda em segundo plano a cada poucos segundos). */
async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, what: string, ms = 15000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`tempo esgotado: ${what}`);
    await sleep(400);
  }
}

/** Último e-mail para o endereço, já montado (retido, sem SMTP). */
async function lastMail(to: string, event: string) {
  return waitFor(async () => {
    const r = await call(`/notifications/outbox?q=${encodeURIComponent(to)}&pageSize=50`, { cookie: ana });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const m = r.body.items.find((x: any) => x.event === event && x.recipient === to && x.status !== 'queued');
    if (!m) return null;
    return (await call(`/notifications/outbox/${m.id}`, { cookie: ana })).body;
  }, `e-mail ${event} para ${to}`);
}
/** Espera haver exatamente n e-mails do tipo para o endereço (todos já processados) e devolve o mais novo. */
async function mailNumber(to: string, event: string, n: number) {
  return waitFor(async () => {
    const r = await call(`/notifications/outbox?q=${encodeURIComponent(to)}&pageSize=50`, { cookie: ana });
    const items = r.body.items.filter((x: any) => x.event === event && x.recipient === to);
    if (items.length !== n || items.some((x: any) => x.status === 'queued')) return null;
    return (await call(`/notifications/outbox/${items[0].id}`, { cookie: ana })).body;
  }, `${n}º e-mail ${event} para ${to}`);
}
const tokenOf = (body: string) => {
  const m = /redefinir-senha\?t=([A-Za-z0-9_%-]+)/.exec(body);
  assert.ok(m, `link no e-mail: ${body}`);
  return decodeURIComponent(m[1]);
};

before(async () => {
  ana = await login('ana@docka.dev', { facilityId: STS01 });
  carrier = await login('transportadora@docka.dev');
  carlos = await login('carlos@docka.dev');
});

test('sininho: avisos de exemplo, contador e marcar como lido', async () => {
  const r = await waitFor(async () => {
    const x = await call('/notifications?limit=50', { cookie: carrier });
    return x.body.items.some((i: any) => i.event === 'appointment_rescheduled') ? x : null;
  }, 'avisos de exemplo entregues');
  assert.equal(r.status, 200);
  const subjects = r.body.items.map((i: any) => i.subject);
  assert.ok(subjects.includes('Agendamento remarcado'), subjects.join('|'));
  assert.ok(subjects.includes('Aviso do terminal'));
  const confirmed = r.body.items.find((i: any) => i.event === 'appointment_confirmed' && i.readAt);
  assert.ok(confirmed, 'o confirmado já estava lido');
  assert.match(confirmed.href, /^\/agendamentos\?id=[0-9a-f-]{36}&date=\d{4}-\d{2}-\d{2}$/);
  // marcar como lido (num banco recém-criado, os avisos de exemplo chegam não lidos)
  const unreadItem = r.body.items.find((i: any) => !i.readAt);
  if (unreadItem) {
    assert.equal((await call('/notifications/read', { method: 'POST', cookie: carrier, body: { ids: [unreadItem.id] } })).status, 204);
    const after = await call('/notifications?limit=50', { cookie: carrier });
    assert.equal(after.body.unread, r.body.unread - 1);
    // marcar os da ana não mexe nos da transportadora
    await call('/notifications/read', { method: 'POST', cookie: ana, body: { all: true } });
    assert.equal((await call('/notifications?limit=50', { cookie: carrier })).body.unread, after.body.unread);
  }
  assert.equal((await call('/notifications/read', { method: 'POST', cookie: carrier, body: {} })).status, 400);
  // a equipe do terminal recebe o motorista aguardando aprovação
  const anaBox = await call('/notifications?limit=50', { cookie: ana });
  const pending = anaBox.body.items.find((i: any) => i.event === 'driver_pending');
  assert.ok(pending, 'aviso de motorista em análise para quem aprova');
  assert.equal(pending.href, '/cadastros/motoristas');
});

test('preferências: padrão, salvar e efeito no e-mail', async () => {
  const p = await call('/notifications/preferences', { cookie: carrier });
  assert.equal(p.status, 200);
  const byEvent = Object.fromEntries(p.body.map((x: any) => [x.event, x.email]));
  assert.equal(byEvent.appointment_cancelled, true);
  assert.equal(byEvent.appointment_confirmed, false);
  const bad = await call('/notifications/preferences', { method: 'PUT', cookie: carrier, body: { items: [{ event: 'xx', email: true }] } });
  assert.equal(bad.status, 400);
  const s = await call('/notifications/preferences', {
    method: 'PUT',
    cookie: carrier,
    body: { items: [{ event: 'appointment_confirmed', email: true }, { event: 'slot_notice', email: false }] },
  });
  assert.equal(s.status, 200);
  const saved = Object.fromEntries(s.body.map((x: any) => [x.event, x.email]));
  assert.equal(saved.appointment_confirmed, true);
  assert.equal(saved.slot_notice, false);
  // volta ao padrão para não afetar outros testes
  await call('/notifications/preferences', {
    method: 'PUT',
    cookie: carrier,
    body: { items: [{ event: 'appointment_confirmed', email: false }, { event: 'slot_notice', email: true }] },
  });
});

test('caixa de saída: só administrador, modo sem SMTP, e-mails dos avisos', async () => {
  assert.equal((await call('/notifications/outbox', { cookie: carrier })).status, 403);
  assert.equal((await call('/notifications/outbox', { cookie: carlos })).status, 403);
  const r = await waitFor(async () => {
    const x = await call('/notifications/outbox?filter=held&q=transportadora%40docka.dev&pageSize=100', { cookie: ana });
    return x.body.items.some((i: any) => i.event === 'appointment_rescheduled') ? x : null;
  }, 'e-mail do remarcado retido');
  assert.equal(r.body.mail.mode, 'outbox');
  assert.ok(r.body.counts.held >= 1);
  const m = r.body.items.find((i: any) => i.event === 'appointment_rescheduled');
  assert.equal(m.recipient, 'transportadora@docka.dev');
  const d = await call(`/notifications/outbox/${m.id}`, { cookie: ana });
  assert.equal(d.status, 200);
  assert.match(d.body.subject, /^Agendamento .+ remarcado$/);
  assert.match(d.body.html, /<!DOCTYPE html>/);
  assert.ok(d.body.html.includes('Rodolog') === false, 'e-mail sem dados de outra empresa no rodapé');
  // o confirmado (padrão: só sininho) não gera e-mail
  const all = await call('/notifications/outbox?q=transportadora%40docka.dev&pageSize=100', { cookie: ana });
  assert.ok(!all.body.items.some((i: any) => i.event === 'appointment_confirmed'));
  // reenviar: volta para a fila e, sem SMTP, fica retido de novo
  assert.equal((await call(`/notifications/outbox/${m.id}/resend`, { method: 'POST', cookie: ana })).status, 204);
  await waitFor(async () => (await call(`/notifications/outbox/${m.id}`, { cookie: ana })).body.status === 'held', 'retido de novo');
  assert.equal((await call('/notifications/outbox/00000000-0000-0000-0000-000000000000', { cookie: ana })).status, 404);
  assert.equal((await call('/notifications/outbox/xyz', { cookie: ana })).status, 404);
  // outro cliente não vê a caixa de saída deste
  const bruno = await login('bruno@docka.dev');
  const other = await call(`/notifications/outbox/${m.id}`, { cookie: bruno });
  assert.equal(other.status, 404);
});

test('esqueci minha senha: resposta igual, link no e-mail, troca e uso único', async () => {
  const before = Date.now();
  const none = await call('/auth/forgot', { method: 'POST', body: { email: 'ninguem@docka.dev' } });
  assert.equal(none.status, 204, 'e-mail sem conta: mesma resposta');
  assert.equal((await call('/auth/forgot', { method: 'POST', body: { email: 'x' } })).status, 400);

  // usuário próprio do teste (não mexe nas contas de exemplo)
  const email = `reset.${unique()}@docka.dev`;
  const roles = (await call('/roles', { cookie: ana })).body;
  const gateRole = (roles.items ?? roles).find((r: any) => r.code === 'gate_operator');
  const created = await call('/users', {
    method: 'POST',
    cookie: ana,
    body: { name: 'Teste Senha', email, userType: 'staff', roles: [{ roleId: gateRole.id, facilityId: STS01 }] },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const temp = created.body.temporaryPassword;
  assert.ok(temp, 'sem sendInvite continua gerando senha temporária');

  assert.equal((await call('/auth/forgot', { method: 'POST', body: { email: email.toUpperCase() } })).status, 204);
  const mail = await mailNumber(email, 'password_reset', 1);
  assert.equal(mail.status, 'held');
  assert.match(mail.subject, /nova senha/i);
  assert.match(mail.body, /em até 30 minutos/);
  assert.match(mail.html, /Criar nova senha/);
  const token = tokenOf(mail.body);
  assert.ok(Date.now() - before < 30000);

  const check = await call('/auth/access/check', { method: 'POST', body: { token } });
  assert.equal(check.status, 200, JSON.stringify(check.body));
  assert.equal(check.body.purpose, 'password_reset');
  assert.equal(check.body.name, 'Teste Senha');
  assert.match(check.body.emailMasked, /^re•••@docka\.dev$/);
  assert.ok(check.body.policy.minLength >= 8);

  assert.equal((await call('/auth/access/check', { method: 'POST', body: { token: 'x'.repeat(43) } })).status, 404);
  const weak = await call('/auth/access/use', { method: 'POST', body: { token, newPassword: 'curta' } });
  assert.equal(weak.status, 400);
  assert.equal(weak.body.fields.newPassword, 'login.reset.weak');
  const ok = await call('/auth/access/use', { method: 'POST', body: { token, newPassword: NEW_PWD } });
  assert.equal(ok.status, 204, JSON.stringify(ok.body));
  // o link vale uma vez só
  assert.equal((await call('/auth/access/use', { method: 'POST', body: { token, newPassword: 'Outra#Senha2026y' } })).status, 404);
  // a senha temporária deixou de valer; a nova entra sem pedir troca
  assert.equal((await call('/auth/login', { method: 'POST', body: { email, password: temp } })).status, 401);
  const li = await call('/auth/login', { method: 'POST', body: { email, password: NEW_PWD } });
  assert.equal(li.status, 200, JSON.stringify(li.body));
  assert.notEqual(li.body.step, 'password');

  // pedido novo anula o anterior
  await call('/auth/forgot', { method: 'POST', body: { email } });
  const t1 = tokenOf((await mailNumber(email, 'password_reset', 2)).body);
  await call('/auth/forgot', { method: 'POST', body: { email } });
  const t2 = tokenOf((await mailNumber(email, 'password_reset', 3)).body);
  assert.notEqual(t1, t2);
  assert.equal((await call('/auth/access/check', { method: 'POST', body: { token: t1 } })).status, 404);
  assert.equal((await call('/auth/access/check', { method: 'POST', body: { token: t2 } })).status, 200);
  // no máximo 3 pedidos a cada 15 minutos: o quarto não gera e-mail
  await call('/auth/forgot', { method: 'POST', body: { email } });
  await sleep(3000);
  await mailNumber(email, 'password_reset', 3);
  assert.equal((await call('/auth/access/check', { method: 'POST', body: { token: t2 } })).status, 200, 'o pedido bloqueado não anula o link anterior');
  // o registro de acessos guarda o pedido e a troca
  const logs = await call(`/logs/access?q=${encodeURIComponent(email)}`, { cookie: ana });
  if (logs.status === 200) {
    const results = (logs.body.items ?? []).map((x: any) => x.result);
    assert.ok(results.includes('reset_requested') && results.includes('reset_completed'), results.join(','));
  }
});

test('convite pelo administrador: sem senha até aceitar, reenviar e link de nova senha', async () => {
  const email = `convite.${unique()}@docka.dev`;
  const roles = (await call('/roles', { cookie: ana })).body;
  const gateRole = (roles.items ?? roles).find((r: any) => r.code === 'gate_operator');
  const r = await call('/users', {
    method: 'POST',
    cookie: ana,
    body: { name: 'Convidada Teste', email, locale: 'es', userType: 'staff', sendInvite: true, roles: [{ roleId: gateRole.id, facilityId: STS01 }] },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.temporaryPassword, undefined, 'convite não mostra senha');
  assert.equal(r.body.invite.mail, 'outbox');
  assert.ok(r.body.inviteExpiresAt);
  assert.equal(r.body.mustChangePassword, true);
  const id = r.body.id;

  const mail = await mailNumber(email, 'invite', 1);
  assert.match(mail.subject, /^Invitación a Docka/, 'e-mail no idioma da pessoa');
  assert.match(mail.body, /Ana .* le invitó/);
  assert.match(mail.body, /72 horas/);
  assert.match(mail.body, /\/es\/redefinir-senha\?t=/);
  const token = tokenOf(mail.body);

  // reenviar anula o primeiro link
  const again = await call(`/users/${id}/invite`, { method: 'POST', cookie: ana });
  assert.equal(again.status, 200);
  assert.equal((await call('/auth/access/check', { method: 'POST', body: { token } })).status, 404);
  const mail2 = await mailNumber(email, 'invite', 2);
  const token2 = tokenOf(mail2.body);
  const check = await call('/auth/access/check', { method: 'POST', body: { token: token2 } });
  assert.equal(check.body.purpose, 'invite');
  assert.equal((await call('/auth/access/use', { method: 'POST', body: { token: token2, newPassword: NEW_PWD } })).status, 204);
  const li = await call('/auth/login', { method: 'POST', body: { email, password: NEW_PWD } });
  assert.equal(li.status, 200);
  assert.notEqual(li.body.step, 'password', 'quem criou a senha pelo convite não troca de novo');
  const after = await call(`/users/${id}`, { cookie: ana });
  assert.equal(after.body.inviteExpiresAt, null);
  assert.equal(after.body.mustChangePassword, false);
  // já entrou: reenviar convite não vale; link de nova senha sim
  assert.equal((await call(`/users/${id}/invite`, { method: 'POST', cookie: ana })).status, 409);
  const reset = await call(`/users/${id}/reset-link`, { method: 'POST', cookie: ana });
  assert.equal(reset.status, 200);
  assert.equal(reset.body.mail, 'outbox');
  await lastMail(email, 'password_reset');
  // administrador não manda link para si mesmo por aqui
  const me = await call('/auth/me', { cookie: ana });
  assert.equal((await call(`/users/${me.body.user.id}/reset-link`, { method: 'POST', cookie: ana })).status, 409);
  // operador sem permissão de usuários
  assert.equal((await call(`/users/${id}/invite`, { method: 'POST', cookie: carlos })).status, 403);
});

test('portal: gestora convida, colega aceita, perfis e desativar', async () => {
  const list = await call('/portal/users', { cookie: carrier });
  assert.equal(list.status, 200, JSON.stringify(list.body));
  const self = list.body.items.find((u: any) => u.isSelf);
  assert.equal(self.email, 'transportadora@docka.dev');
  assert.equal(self.role, 'carrier_admin');
  assert.equal((await call('/portal/users', { cookie: ana })).status, 403, 'terminal não usa o portal');
  assert.equal((await call(`/portal/users/${self.id}/disable`, { method: 'POST', cookie: carrier })).status, 409);

  const email = `colega.${unique()}@rodolog.com.br`;
  const bad = await call('/portal/users', { method: 'POST', cookie: carrier, body: { name: 'X', email: 'nope' } });
  assert.equal(bad.status, 400);
  const extra = await call('/portal/users', { method: 'POST', cookie: carrier, body: { name: 'Colega', email, role: 'admin' } });
  assert.equal(extra.status, 400, 'só perfis de transportadora');
  const r = await call('/portal/users', { method: 'POST', cookie: carrier, body: { name: 'Marcos Lima', email, role: 'carrier_user' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.status, 'invited');
  assert.equal(r.body.role, 'carrier_user');
  const dup = await call('/portal/users', { method: 'POST', cookie: carrier, body: { name: 'Marcos Lima', email } });
  assert.equal(dup.status, 409);

  const mail = await lastMail(email, 'invite');
  assert.match(mail.body, /Paula Rocha .* pela Rodolog Sul/);
  const token = tokenOf(mail.body);
  assert.equal((await call('/auth/access/use', { method: 'POST', body: { token, newPassword: NEW_PWD } })).status, 204);

  const li = await call('/auth/login', { method: 'POST', body: { email, password: NEW_PWD } });
  assert.equal(li.status, 200, JSON.stringify(li.body));
  const cookie = (li.setCookie ?? '').split(';')[0];
  const me = await call('/auth/me', { cookie });
  assert.equal(me.body.role.code, 'carrier_user');
  assert.equal(me.body.facility.id, STS01, 'mesma instalação da gestora');
  assert.ok(me.body.permissions.includes('carrier.portal'));
  assert.ok(!me.body.permissions.includes('carrier.users'), 'operador não gerencia usuários');
  assert.equal((await call('/portal/users', { cookie })).status, 403);
  // vê o portal da própria empresa
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  assert.equal((await call(`/portal?facilityId=${STS01}&date=${today}`, { cookie })).body.company.name, 'Rodolog Sul');

  // desativar derruba a sessão na hora
  const dis = await call(`/portal/users/${r.body.id}/disable`, { method: 'POST', cookie: carrier });
  assert.equal(dis.status, 200);
  assert.equal(dis.body.status, 'disabled');
  assert.equal((await call('/auth/me', { cookie })).status, 401);
  assert.equal((await call('/auth/login', { method: 'POST', body: { email, password: NEW_PWD } })).status, 403);
  const en = await call(`/portal/users/${r.body.id}/enable`, { method: 'POST', cookie: carrier });
  assert.equal(en.body.status, 'active');

  // usuário de outra empresa: não aparece, não desativa
  const staff = (await call('/users?q=carlos', { cookie: ana })).body.items[0];
  assert.equal((await call(`/portal/users/${staff.id}/disable`, { method: 'POST', cookie: carrier })).status, 404);
  assert.ok(!(await call('/portal/users', { cookie: carrier })).body.items.some((u: any) => u.email === 'carlos@docka.dev'));
});

test('portal: motorista novo avisa quem aprova no terminal', async () => {
  const beforeCount = (await call('/notifications?limit=50', { cookie: ana })).body.items.filter((i: any) => i.event === 'driver_pending').length;
  // motorista estrangeiro (sem CPF) para não depender de gerador de documento
  const doc = `X${unique()}`.slice(0, 12).toUpperCase();
  const r = await call('/portal/drivers', {
    method: 'POST',
    cookie: carrier,
    body: {
      fullName: 'Juan Pereyra Teste', nationality: 'AR', idDocumentType: 'DNI', idDocumentNumber: doc, phone: '+54 11 5555-0000',
      cnhNumber: doc, cnhCategory: 'E', cnhExpiresOn: '2030-01-01', licenseCountry: 'AR', locale: 'es',
    },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await waitFor(async () => {
    const x = await call('/notifications?limit=50', { cookie: ana });
    return x.body.items.filter((i: any) => i.event === 'driver_pending').length > beforeCount;
  }, 'aviso para a equipe do terminal');
  const x = await call('/notifications?limit=50', { cookie: ana });
  const n = x.body.items.find((i: any) => i.event === 'driver_pending' && i.body.includes('Juan Pereyra Teste'));
  assert.ok(n, 'texto com o nome do motorista');
  assert.ok(n.body.includes('Rodolog Sul'), n.body);
});

test('conta bloqueada por tentativas: e-mail de aviso para a pessoa', async () => {
  const email = `bloq.${unique()}@docka.dev`;
  const roles = (await call('/roles', { cookie: ana })).body;
  const gateRole = (roles.items ?? roles).find((r: any) => r.code === 'gate_operator');
  const c = await call('/users', { method: 'POST', cookie: ana, body: { name: 'Bloqueio Teste', email, userType: 'staff', roles: [{ roleId: gateRole.id, facilityId: STS01 }] } });
  assert.equal(c.status, 201);
  for (let i = 0; i < 6; i++) await call('/auth/login', { method: 'POST', body: { email, password: `errada-${i}` } });
  const mail = await lastMail(email, 'account_locked');
  assert.match(mail.subject, /bloqueado/i);
  void PASSWORD;
  void T1;
});
