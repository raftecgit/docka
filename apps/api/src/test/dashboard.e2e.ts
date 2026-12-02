/** Painel: indicadores, fluxo, situação, caminhões, alertas, pistas e pontualidade, nos três períodos. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, login, STS01 } from './helpers';

let ana = '';
before(async () => {
  ana = await login('ana@docka.dev', { facilityId: STS01 });
});

test('painel de hoje', async () => {
  const r = await call(`/dashboard?facilityId=${STS01}`, { cookie: ana });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const d = r.body;
  assert.equal(d.period, 'today');
  assert.equal(d.flowUnit, 'hour');
  assert.ok(d.kpis.scheduled > 100 && d.kpis.served > 0, JSON.stringify(d.kpis));
  assert.ok(d.kpis.occupancyPct > 0 && d.kpis.occupancyPct <= 100);
  assert.ok(d.kpis.avgTurnMin > 0);
  assert.ok(d.flow.length >= 10 && d.flow.every((b: any) => /^\d{2}$/.test(b.key)), 'uma barra por hora');
  assert.ok(d.flow.some((b: any) => b.arrived > 0));
  assert.equal(d.statusMix.length, 7);
  assert.equal(d.statusMix.find((x: any) => x.group === 'completed').count, d.kpis.served);
  assert.ok(d.lanes.length >= 2);
  assert.ok(d.carriers.length >= 1 && d.carriers.every((c: any) => c.pct >= 0 && c.pct <= 100));
  assert.ok(Array.isArray(d.alerts));
  assert.equal(d.trucks.length, d.kpis.inTerminal > 100 ? 100 : d.kpis.inTerminal);
});

test('7 e 30 dias, validação e permissão', async () => {
  const w = (await call(`/dashboard?facilityId=${STS01}&period=7d`, { cookie: ana })).body;
  assert.equal(w.flowUnit, 'day');
  assert.equal(w.flow.length, 7, 'um dia por barra');
  assert.equal((await call(`/dashboard?facilityId=${STS01}&period=30d`, { cookie: ana })).body.flow.length, 30);
  assert.equal((await call(`/dashboard?facilityId=${STS01}&period=1y`, { cookie: ana })).status, 400);
  const carlos = await login('carlos@docka.dev');
  assert.equal((await call(`/dashboard?facilityId=${STS01}`, { cookie: carlos })).status, 200, 'operador de gate vê o painel');
  const bruno = await login('bruno@docka.dev');
  assert.equal((await call(`/dashboard?facilityId=${STS01}`, { cookie: bruno })).status, 400, 'outro cliente não');
});
