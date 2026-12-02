/** Relatórios: os sete relatórios, validação do período, permissão e conferência dos números com o banco. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { REPORT_KEYS } from '@docka/shared';
import { call, login, STS01 } from './helpers';

let ana = '';
const fmt = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(d);
const today = fmt(new Date());
const from = fmt(new Date(Date.now() - 29 * 86400000));
/** Os testes de soma usam só dias passados: os outros testes criam e cancelam agendamentos de hoje ao mesmo tempo. */
const yesterday = fmt(new Date(Date.now() - 86400000));
const get = (key: string, f = from, t = today, cookie = ana) => call(`/reports/${key}?facilityId=${STS01}&from=${f}&to=${t}`, { cookie });

before(async () => {
  ana = await login('ana@docka.dev', { facilityId: STS01 });
});

test('relatórios: todos respondem com colunas, linhas e resumo', async () => {
  for (const key of REPORT_KEYS) {
    const r = await get(key);
    assert.equal(r.status, 200, `${key}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.key, key);
    assert.equal(r.body.timezone, 'America/Sao_Paulo');
    assert.ok(r.body.columns.length > 2, key);
    assert.ok(r.body.columns.some((c: any) => c.key === r.body.label), `${key}: coluna do rótulo`);
    for (const row of r.body.rows) for (const c of r.body.columns) assert.ok(c.key in row, `${key}: ${c.key}`);
  }
});

test('gate: o total bate com a soma dos dias e com a lista de agendamentos', async () => {
  const r = await get('gate', from, yesterday);
  assert.ok(r.body.rows.length >= 2, 'há histórico');
  for (const k of ['booked', 'completed', 'noShow', 'cancelled']) {
    assert.equal(r.body.totals[k], r.body.rows.reduce((s: number, x: any) => s + x[k], 0), k);
  }
  const t = r.body.totals;
  assert.equal(t.noShowPct, Math.round((1000 * t.noShow) / t.booked) / 10);
  assert.ok(t.onTimePct > 0 && t.onTimePct <= 100);
  // ontem confere com a lista de agendamentos do dia
  const row = r.body.rows.find((x: any) => x.day === yesterday);
  const list = await call(`/appointments?facilityId=${STS01}&date=${yesterday}&pageSize=1`, { cookie: ana });
  assert.equal(list.status, 200);
  assert.ok(row, 'linha de ontem');
  assert.equal(row.booked + row.cancelled, list.body.total, 'agendados + cancelados = total da lista do dia');
});

test('transportadoras e operações: totais coerentes com o gate', async () => {
  const [gate, carriers, ops] = await Promise.all([get('gate', from, yesterday), get('carriers', from, yesterday), get('operations', from, yesterday)]);
  assert.equal(carriers.body.totals.booked, gate.body.totals.booked);
  assert.equal(carriers.body.rows.reduce((s: number, x: any) => s + x.booked, 0), gate.body.totals.booked);
  assert.equal(ops.body.totals.booked, gate.body.totals.booked);
  assert.ok(ops.body.rows.every((x: any) => x.capacity >= 0));
  const hours = await get('hours', from, yesterday);
  assert.equal(hours.body.rows.reduce((s: number, x: any) => s + x.booked, 0), gate.body.totals.booked);
});

test('relatórios: período inválido, relatório inexistente e permissão', async () => {
  const bad = await get('gate', today, from);
  assert.equal(bad.status, 400);
  assert.equal(bad.body.fields.to, 'reports.errors.order');
  const long = await get('gate', fmt(new Date(Date.now() - 200 * 86400000)), today);
  assert.equal(long.body.fields.to, 'reports.errors.span');
  assert.equal((await get('nada')).status, 404);
  assert.equal((await call(`/reports/gate?facilityId=x&from=${from}&to=${today}`, { cookie: ana })).status, 400);
  const carlos = await login('carlos@docka.dev', { facilityId: STS01 });
  assert.equal((await get('gate', from, today, carlos)).status, 403);
  const carrier = await login('transportadora@docka.dev');
  assert.equal((await get('carriers', from, today, carrier)).status, 403, 'transportadora não vê dados das outras');
});
