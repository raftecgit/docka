/**
 * Agendamentos: lista, checagens (motorista, veículo, carga, bloqueios, navio), vagas da janela, criar, remarcar,
 * cancelar, no-show, liberação. Usa os dados do seed (STS01, MAES612S com booking LAZ612001).
 */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, login, STS01 } from './helpers';

const TZ = 'America/Sao_Paulo';
const localDay = (offsetDays: number) => new Date(Date.now() + offsetDays * 86400000).toLocaleDateString('en-CA', { timeZone: TZ });
const JOAO = 'd0000000-0000-0000-0000-000000000001';
const SERGIO = 'd0000000-0000-0000-0000-000000000005';
const IN_YARD = 'MSKU7654328'; // no pátio, sem bloqueio
const HELD = 'TGHU8800115'; // no pátio, bloqueio aduaneiro
const FREE_BOX = 'HLXU6612094'; // no pátio, sem bloqueio

let ana = '';
let carlos = '';
let bruno = '';
let alfa = '';
let via = '';
let imp = '';
let exp = '';
let truck = '';
let blockedTruck = '';
const ops: Record<string, string> = {};

before(async () => {
  ana = await login('ana@docka.dev', { facilityId: STS01 });
  carlos = await login('carlos@docka.dev');
  bruno = await login('bruno@docka.dev');
  const cs = (await call('/catalog-options/companies?type=trucking', { cookie: ana })).body;
  alfa = cs.find((c: any) => c.label === 'Transportadora Alfa').id;
  // Via Porto está suspensa no seed (não aparece nas opções)
  via = (await call('/companies?q=via%20porto&status=all', { cookie: ana })).body.items[0].id;
  for (const o of (await call('/catalog-options/operation_types', { cookie: ana })).body) ops[o.label.match(/\((\w+)\)$/)[1]] = o.id;
  imp = ops.IMP_FULL;
  exp = ops.EXP_FULL;
  const res = (await call(`/appointments/resources?companyId=${alfa}`, { cookie: ana })).body;
  truck = res.vehicles.find((v: any) => v.label === 'GHN5C45').id; // o ABC1D23 recebe bloqueio agendado no teste de cadastros
  blockedTruck = (await call(`/appointments/resources?companyId=${via}`, { cookie: ana })).body.vehicles.find((v: any) => v.status === 'blocked').id;
  // solta os contêineres de teste que ficaram presos em agendamento de uma rodada interrompida
  for (const box of [IN_YARD, HELD, FREE_BOX, 'CAIU5520985', 'MRKU2290010']) {
    for (const off of [0, 1, 2, 3]) {
      const r = await call(`/appointments?facilityId=${STS01}&date=${localDay(off)}&q=${box}`, { cookie: ana });
      for (const a of r.body.items ?? []) {
        if (['requested', 'pending_release', 'confirmed', 'en_route'].includes(a.status)) {
          await call(`/appointments/${a.id}/cancel`, { method: 'POST', cookie: ana, body: { reason: 'Limpeza do teste' } });
        }
      }
    }
  }
});

/** Primeira janela com vaga (e, se pedido, dentro da janela do navio). */
async function freeSlot(op: string, date: string, extra = '') {
  const r = await call(`/appointments/availability?facilityId=${STS01}&operationTypeId=${op}&date=${date}&companyId=${alfa}${extra}`, { cookie: ana });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { all: r.body as any[], free: (r.body as any[]).find((s) => !s.reason && !s.vesselReason && s.free > 1) };
}
const draft = (o: Record<string, unknown> = {}) => ({
  facilityId: STS01, operationTypeId: imp, companyId: alfa, driverId: JOAO, vehicleId: truck,
  items: [{ containerNumber: IN_YARD, customsDocType: 'DI', customsDocNumber: '26/1234567-8' }], ...o,
});

test('lista do dia: abas, busca, permissões', async () => {
  const r = await call(`/appointments?facilityId=${STS01}&date=${localDay(0)}`, { cookie: ana });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.counts.all > 100, `agendamentos hoje: ${r.body.counts.all}`);
  assert.ok(r.body.counts.completed > 0);
  const it = r.body.items[0];
  assert.ok(it.reference.startsWith('AG-') && it.operationTypeName && it.companyName && it.startsAt);
  const plate = r.body.items.find((x: any) => x.plate).plate;
  const q = await call(`/appointments?facilityId=${STS01}&date=${localDay(0)}&q=${plate.toLowerCase()}`, { cookie: ana });
  assert.ok(q.body.items.length > 0 && q.body.items.every((x: any) => x.plate === plate), 'busca pela placa');
  // os bloqueios do seed caem hoje (se for cedo) ou amanhã
  const pend = [];
  for (const off of [0, 1]) pend.push(...(await call(`/appointments?facilityId=${STS01}&date=${localDay(off)}&tab=pending`, { cookie: ana })).body.items);
  assert.ok(pend.some((x: any) => x.holds.length > 0), 'aguardando liberação com bloqueio');
  assert.equal((await call(`/appointments?facilityId=${STS01}&date=${localDay(0)}`, { cookie: carlos })).status, 200, 'operador de gate vê');
  assert.equal((await call(`/appointments?facilityId=${STS01}&date=${localDay(0)}`, { cookie: bruno })).status, 400, 'outro cliente não');
});

test('checagens: carga, motorista, veículo, preenchimento', async () => {
  const bad = await call('/appointments/check', { method: 'POST', cookie: ana, body: draft({ items: [{ containerNumber: 'MSKU7654321' }] }) });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.fields['items.0.containerNumber'], 'validation.container', 'dígito verificador');
  const none = await call('/appointments/check', { method: 'POST', cookie: ana, body: draft({ items: [{}] }) });
  assert.equal(none.body.fields['items.0.containerNumber'], 'validation.required');

  const ok = await call('/appointments/check', { method: 'POST', cookie: ana, body: draft() });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  const keys = ok.body.checks.map((c: any) => c.key);
  assert.ok(keys.includes('unit.inYard') && keys.includes('release.ok') && keys.includes('driver.cnhOk') && keys.includes('driver.gatePassOk'), keys.join(','));
  assert.equal(ok.body.blocking, false);
  assert.equal(ok.body.status, 'confirmed');

  const held = await call('/appointments/check', { method: 'POST', cookie: ana, body: draft({ items: [{ containerNumber: HELD }] }) });
  assert.ok(held.body.checks.some((c: any) => c.key === 'hold.customs' && c.level === 'warn'));
  assert.equal(held.body.status, 'pending_release', 'bloqueio → aguarda liberação');

  const wrong = await call('/appointments/check', { method: 'POST', cookie: ana, body: draft({ driverId: SERGIO, companyId: via, vehicleId: blockedTruck }) });
  const err = wrong.body.checks.filter((c: any) => c.level === 'error').map((c: any) => c.key);
  assert.ok(['driver.notLinked', 'driver.inactive', 'vehicle.blocked', 'company.inactive'].every((k) => err.includes(k)), err.join(','));
  assert.equal(wrong.body.blocking, true);
});

test('janelas: lotada, só prioritários, navio (cutoff) e booking', async () => {
  const t = await freeSlot(imp, localDay(1));
  const reasons = new Set(t.all.map((s) => s.reason));
  assert.ok(reasons.has('full') || reasons.has('priorityOnly'), [...reasons].join(','));
  const prio = (await call(`/appointments/availability?facilityId=${STS01}&operationTypeId=${imp}&date=${localDay(1)}&companyId=${alfa}&priority=true`, { cookie: ana })).body;
  const sumFree = (xs: any[]) => xs.reduce((a, s) => a + s.free, 0);
  assert.ok(sumFree(prio) > sumFree(t.all), 'prioritário enxerga as vagas reservadas');

  // exportação: booking da MAERSK SANTANA; depois do cutoff seco a janela fica bloqueada
  const chk = await call('/appointments/check', {
    method: 'POST', cookie: ana,
    body: draft({ operationTypeId: exp, items: [{ containerNumber: 'MSCU4300213', bookingNumber: 'laz612001' }] }),
  });
  assert.equal(chk.status, 201, JSON.stringify(chk.body));
  assert.equal(chk.body.booking.visitRef, 'MAES612S');
  assert.equal(chk.body.vesselKind, 'export_dry');
  const av = (await call(
    `/appointments/availability?facilityId=${STS01}&operationTypeId=${exp}&date=${localDay(2)}&companyId=${alfa}&vesselVisitId=${chk.body.vesselVisitId}&lineId=${chk.body.lineId}&kind=export_dry`,
    { cookie: ana },
  )).body;
  assert.ok(av.length > 0 && av.every((s: any) => s.vesselReason === 'afterCutoff'), 'depois de amanhã já passou do cutoff');
  const late = av[0];
  const blocked = await call('/appointments', {
    method: 'POST', cookie: ana,
    body: draft({ operationTypeId: exp, slotId: late.slotId, items: [{ containerNumber: 'MSCU4300213', bookingNumber: 'LAZ612001' }] }),
  });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, 'appointments.errors.blocked');
  assert.ok(blocked.body.details.some((c: any) => c.key === 'vessel.afterCutoff'));

  const noBooking = await call('/appointments/check', { method: 'POST', cookie: ana, body: draft({ operationTypeId: exp, items: [{ containerNumber: 'MSCU4300213', bookingNumber: 'XYZ999' }] }) });
  assert.ok(noBooking.body.checks.some((c: any) => c.key === 'booking.needVessel' && c.level === 'error'));
});

test('criar, duplicado, remarcar, cancelar, no-show, liberação', async () => {
  const { free } = await freeSlot(imp, localDay(1));
  const before = (await call(`/slots/${free.slotId}`, { cookie: ana })).body.booked;
  const c = await call('/appointments', { method: 'POST', cookie: ana, body: draft({ slotId: free.slotId, notes: 'Teste e2e' }) });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const a = c.body;
  assert.match(a.reference, /^AG-\d{6}$/);
  assert.equal(a.status, 'confirmed');
  assert.ok(a.qrToken && a.qrToken.length >= 20, 'QR');
  assert.equal(a.items[0].containerNumber, IN_YARD);
  assert.equal(a.events[0].event, 'created');
  assert.equal((await call(`/slots/${free.slotId}`, { cookie: ana })).body.booked, before + 1, 'janela contou o agendamento');

  const dup = await call('/appointments', { method: 'POST', cookie: ana, body: draft({ slotId: free.slotId }) });
  assert.equal(dup.status, 409);
  assert.ok(dup.body.details.some((x: any) => x.key === 'unit.duplicate' && x.values.ref === a.reference));

  // remarcar para outra janela com vaga
  const other = (await freeSlot(imp, localDay(2))).free;
  const r = await call(`/appointments/${a.id}/reschedule`, { method: 'POST', cookie: ana, body: { slotId: other.slotId } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.slotId, other.slotId);
  assert.equal(r.body.rescheduleCount, 1);
  assert.ok(r.body.events.some((e: any) => e.event === 'rescheduled'));
  assert.equal((await call(`/slots/${free.slotId}`, { cookie: ana })).body.booked, before, 'liberou a vaga antiga');

  assert.equal((await call(`/appointments/${a.id}/no-show`, { method: 'POST', cookie: ana })).body.code, 'appointments.errors.noShowEarly');
  assert.equal((await call(`/appointments/${a.id}/resend-qr`, { method: 'POST', cookie: ana })).status, 201);

  assert.equal((await call(`/appointments/${a.id}/cancel`, { method: 'POST', cookie: ana, body: { reason: '' } })).body.fields.reason, 'slots.errors.reason');
  const x = await call(`/appointments/${a.id}/cancel`, { method: 'POST', cookie: ana, body: { reason: 'Carga não liberada a tempo' } });
  assert.equal(x.body.status, 'cancelled');
  assert.equal(x.body.cancelReason, 'Carga não liberada a tempo');
  assert.equal(x.body.qrToken, null, 'cancelado não mostra QR');
  assert.equal((await call(`/appointments/${a.id}/cancel`, { method: 'POST', cookie: ana, body: { reason: 'de novo' } })).status, 409);
  assert.equal((await call(`/appointments/${a.id}`, { cookie: bruno })).status, 404, 'outro cliente não vê');

  // contêiner bloqueado: cria aguardando liberação
  const slot2 = (await freeSlot(imp, localDay(1))).free;
  const h = await call('/appointments', { method: 'POST', cookie: ana, body: draft({ slotId: slot2.slotId, items: [{ containerNumber: HELD }] }) });
  assert.equal(h.status, 201, JSON.stringify(h.body));
  assert.equal(h.body.status, 'pending_release');
  assert.deepEqual(h.body.holds, ['customs']);
  const rv = await call(`/appointments/${h.body.id}/revalidate`, { method: 'POST', cookie: ana });
  assert.equal(rv.body.status, 'pending_release', 'continua bloqueado');
  await call(`/appointments/${h.body.id}/cancel`, { method: 'POST', cookie: ana, body: { reason: 'Limpeza do teste' } });

  // operador de gate não cancela
  const s3 = (await freeSlot(imp, localDay(1))).free;
  const g = await call('/appointments', { method: 'POST', cookie: carlos, body: draft({ slotId: s3.slotId, items: [{ containerNumber: FREE_BOX }] }) });
  assert.equal(g.status, 201, JSON.stringify(g.body));
  assert.equal((await call(`/appointments/${g.body.id}/cancel`, { method: 'POST', cookie: carlos, body: { reason: 'Teste' } })).status, 403);
  await call(`/appointments/${g.body.id}/cancel`, { method: 'POST', cookie: ana, body: { reason: 'Limpeza do teste' } });
});

test("carreta: até dois contêineres, só se os dois forem de 20'", async () => {
  // os dois estão no pátio como 45G1 (40' HC): não cabem juntos
  const big = await call('/appointments/check', { method: 'POST', cookie: ana, body: draft({ items: [{ containerNumber: IN_YARD }, { containerNumber: FREE_BOX }] }) });
  assert.equal(big.status, 400);
  assert.equal(big.body.fields['items.0.isoType'], 'appointments.errors.onlyTwenty');
  assert.equal(big.body.fields['items.1.isoType'], 'appointments.errors.onlyTwenty');
  // fora do pátio e sem tipo ISO: precisa informar
  const unknown = await call('/appointments/check', { method: 'POST', cookie: ana, body: draft({ items: [{ containerNumber: 'CAIU5520985' }, { containerNumber: 'MRKU2290010' }] }) });
  assert.equal(unknown.body.fields['items.0.isoType'], 'appointments.errors.isoRequired');
  const mixed = await call('/appointments/check', { method: 'POST', cookie: ana, body: draft({ items: [{ containerNumber: 'CAIU5520985', isoType: '22G1' }, { containerNumber: 'MRKU2290010', isoType: '45G1' }] }) });
  assert.equal(mixed.body.fields['items.1.isoType'], 'appointments.errors.onlyTwenty');
  assert.equal(mixed.body.fields['items.0.isoType'], undefined);
  const three = await call('/appointments/check', { method: 'POST', cookie: ana, body: draft({ items: [{ containerNumber: 'CAIU5520985', isoType: '22G1' }, { containerNumber: 'MRKU2290010', isoType: '22G1' }, { containerNumber: 'TCLU3301876', isoType: '22G1' }] }) });
  assert.equal(three.body.fields.items, 'appointments.errors.tooManyItems');

  // dois de 20': agenda, e o de um contêiner só pega o tipo do pátio
  const { free } = await freeSlot(imp, localDay(1));
  const two = await call('/appointments', { method: 'POST', cookie: ana, body: draft({ slotId: free.slotId, items: [{ containerNumber: 'CAIU5520985', isoType: '22g1' }, { containerNumber: 'MRKU2290010', isoType: '22R1' }] }) });
  assert.equal(two.status, 201, JSON.stringify(two.body));
  assert.deepEqual(two.body.items.map((i: any) => i.isoType).sort(), ['22G1', '22R1']);
  await call(`/appointments/${two.body.id}/cancel`, { method: 'POST', cookie: ana, body: { reason: 'Limpeza do teste' } });
  const one = await call('/appointments', { method: 'POST', cookie: ana, body: draft({ slotId: free.slotId }) });
  assert.equal(one.status, 201, JSON.stringify(one.body));
  assert.equal(one.body.items[0].isoType, '45G1', 'tipo ISO vindo do pátio');
  await call(`/appointments/${one.body.id}/cancel`, { method: 'POST', cookie: ana, body: { reason: 'Limpeza do teste' } });
});
