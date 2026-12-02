/** Navios e bookings: recebimento de exportação por navio e cadastro manual de bookings. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, login, STS01 } from './helpers';

const MAES = '7e000000-0000-0000-0000-000000000002';
let ana = '';
let lineId = '';
before(async () => {
  ana = await login('ana@docka.dev', { facilityId: STS01 });
});

test('navios com recebimento e detalhe da MAES612S', async () => {
  const r = await call(`/vessel-export?facilityId=${STS01}`, { cookie: ana });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const card = r.body.find((v: any) => v.visitId === MAES);
  assert.ok(card, 'MAES612S na lista');
  assert.ok(card.booked > 0 && card.received > 0);

  const d = (await call(`/vessel-export/${MAES}`, { cookie: ana })).body;
  const k = d.kpis;
  assert.equal(k.booked, k.received + k.missing, JSON.stringify(k));
  assert.equal(k.missing, k.scheduled + k.unscheduled);
  assert.ok(k.over >= 2, 'LAZ612007 tem excedente');
  assert.ok(d.ports.length >= 4);
  assert.equal(d.ports.reduce((a: number, p: any) => a + p.booked, 0), k.booked);
  const states = new Set(d.bookings.map((b: any) => b.state));
  for (const s of ['complete', 'partial', 'none', 'over', 'cancelled']) assert.ok(states.has(s), `situação ${s}`);
  assert.equal(d.bookings.find((b: any) => b.bookingNumber === 'LAZ612005').state, 'complete');
  assert.ok(Array.isArray(d.edi));
  assert.ok(d.lines.length >= 1);
  lineId = d.lines[0].id;
  assert.equal((await call(`/vessel-export/00000000-0000-0000-0000-000000000000`, { cookie: ana })).status, 404);
});

test('booking: detalhe com contêineres', async () => {
  const d = (await call(`/vessel-export/${MAES}`, { cookie: ana })).body;
  const b = d.bookings.find((x: any) => x.bookingNumber === 'LAZ612003');
  const r = await call(`/bookings/${b.id}`, { cookie: ana });
  assert.equal(r.status, 200);
  assert.equal(r.body.containers.filter((c: any) => c.status === 'received').length, b.received);
  assert.equal(r.body.containers.filter((c: any) => c.status === 'scheduled').length, b.scheduled);
});

test('criar, editar, validar, duplicar e cancelar booking', async () => {
  const nbr = `TST${Date.now().toString().slice(-7)}`;
  const body = {
    vesselVisitId: MAES, shippingLineId: lineId, bookingNumber: nbr, shipperCompanyId: null, shipperName: 'Exportadora Teste',
    overrideCutoff: false, lines: [{ podUnlocode: 'NLRTM', isoType: '45G1', quantity: 3, isDangerous: false, imoClass: null, commodity: 'Café' }],
  };
  const c = await call('/bookings', { method: 'POST', cookie: ana, body });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.equal(c.body.booked, 3);
  assert.equal(c.body.state, 'none');
  assert.equal(c.body.source, 'manual');

  const dup = await call('/bookings', { method: 'POST', cookie: ana, body });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.code, 'bookings.errors.duplicate');

  const bad = await call('/bookings', { method: 'POST', cookie: ana, body: { ...body, bookingNumber: 'x', lines: [{ ...body.lines[0], podUnlocode: 'roterdam' }] } });
  assert.equal(bad.status, 400);
  assert.ok(bad.body.fields.bookingNumber && bad.body.fields['lines.0.podUnlocode'], JSON.stringify(bad.body));
  const noLine = await call('/bookings', { method: 'POST', cookie: ana, body: { ...body, bookingNumber: nbr + 'X', shippingLineId: '00000000-0000-0000-0000-000000000000' } });
  assert.equal(noLine.status, 400);
  assert.equal(noLine.body.fields.shippingLineId, 'catalog.invalidRef');

  const e = await call(`/bookings/${c.body.id}`, {
    method: 'PATCH', cookie: ana,
    body: { ...body, vesselVisitId: '7e000000-0000-0000-0000-000000000003', overrideCutoff: true, lines: [...body.lines, { ...body.lines[0], podUnlocode: 'BEANR', isoType: '22G1', quantity: 2 }] },
  });
  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.equal(e.body.booked, 5);
  assert.equal(e.body.vesselVisitId, '7e000000-0000-0000-0000-000000000003', 'rolou para outro navio');
  assert.equal(e.body.overrideCutoff, true);
  assert.deepEqual(e.body.pods.sort(), ['BEANR', 'NLRTM']);

  const s = await call(`/bookings/${c.body.id}/status`, { method: 'POST', cookie: ana, body: { status: 'cancelled' } });
  assert.equal(s.body.state, 'cancelled');
  assert.equal(s.body.missing, 0);
});

test('permissões', async () => {
  const carlos = await login('carlos@docka.dev');
  assert.equal((await call(`/vessel-export?facilityId=${STS01}`, { cookie: carlos })).status, 403);
  assert.equal((await call(`/bookings/00000000-0000-0000-0000-000000000000`, { cookie: ana })).status, 404);
  assert.equal((await call(`/bookings/nope`, { cookie: ana })).status, 404);
});
