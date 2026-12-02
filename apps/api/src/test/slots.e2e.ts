/**
 * Janelas do gate: grade do dia, modelo semanal (geração), ajuste e fechamento de janela, restrições e aviso.
 * O modelo de teste é criado no STS02 para não mexer na grade de exemplo do STS01.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, login, STS01 } from './helpers';

const STS02 = 'f1111111-0000-0000-0000-000000000002';
const TZ = 'America/Sao_Paulo';
const localDay = (offsetDays: number) => new Date(Date.now() + offsetDays * 86400000).toLocaleDateString('en-CA', { timeZone: TZ });
const localHour = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
/** Data/hora local de São Paulo (UTC−3) em ISO. */
const sp = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00-03:00`).toISOString();

let ana = '';
let carlos = '';
let bruno = '';
let impType = '';
let expType = '';
const created: string[] = [];
const constraints: string[] = [];

before(async () => {
  ana = await login('ana@docka.dev', { facilityId: STS01 });
  carlos = await login('carlos@docka.dev');
  bruno = await login('bruno@docka.dev');
  const t = await call(`/slot-templates?facilityId=${STS01}`, { cookie: ana });
  impType = t.body.templates.find((x: any) => x.operationTypeCode === 'IMP_FULL').operationTypeId;
  expType = t.body.templates.find((x: any) => x.operationTypeCode === 'EXP_FULL').operationTypeId;
});

after(async () => {
  for (const id of constraints) await call(`/capacity-constraints/${id}/cancel`, { method: 'POST', cookie: ana });
  for (const id of created) await call(`/slot-templates/${id}`, { method: 'DELETE', cookie: ana });
});

test('grade do dia: colunas, restrição, janela fechada, navios e permissões', async () => {
  const today = localDay(0);
  const r = await call(`/slots/day?facilityId=${STS01}&date=${today}`, { cookie: ana });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const d = r.body;
  assert.equal(d.timezone, TZ);
  assert.equal(d.types[0].code, 'IMP_FULL', 'importação é a primeira coluna');
  assert.ok(d.slots.length >= 60, `janelas no dia: ${d.slots.length}`);
  if (new Date(`${today}T12:00:00-03:00`).getDay() !== 0) {
    assert.ok(d.constraints.some((c: any) => c.reason.includes('RTG') && c.value === 12), 'restrição do RTG');
    const rtg = d.slots.find((s: any) => s.operationTypeId === impType && localHour(s.startsAt) === '14:00');
    assert.equal(rtg.effectiveCapacity, 12, 'capacidade reduzida pela restrição');
    assert.ok(d.slots.some((s: any) => s.isClosed && s.closedReason?.includes('Almoço')), 'janela fechada à mão');
  }
  assert.ok(d.totals.capacity > 0 && d.totals.booked > 0 && d.totals.free <= d.totals.capacity);
  assert.ok(d.vessels.some((v: any) => v.visitRef === 'MAES612S' && v.receivingOpen), 'navio com recebimento aberto');

  assert.equal((await call(`/slots/day?facilityId=${STS01}&date=${today}`, { cookie: carlos })).status, 200, 'operador de gate consulta');
  const slot = d.slots[0].id;
  assert.equal((await call(`/slots/${slot}`, { method: 'PATCH', cookie: carlos, body: { capacity: 1 } })).status, 403, 'mas não altera');
  assert.equal((await call(`/slots/day?facilityId=${STS01}&date=${today}`, { cookie: bruno })).status, 400, 'outro cliente não vê a instalação');
  assert.equal((await call(`/slots/${slot}`, { cookie: bruno })).status, 404, 'nem a janela');
});

test('modelo semanal: validação, sobreposição, geração, mudança e exclusão', async () => {
  const base = {
    facilityId: STS02, operationTypeId: impType, weekdays: [0, 1, 2, 3, 4, 5, 6], startTime: '08:00', endTime: '12:00',
    slotMinutes: 60, capacity: 10, priorityReserved: 1, validFrom: localDay(-1),
  };
  const noDays = await call('/slot-templates', { method: 'POST', cookie: ana, body: { ...base, weekdays: [] } });
  assert.equal(noDays.body.fields.weekdays, 'slots.errors.weekdays');
  const bad = await call('/slot-templates', { method: 'POST', cookie: ana, body: { ...base, endTime: '09:30', priorityReserved: 20 } });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.fields.slotMinutes, 'slots.errors.span');
  assert.equal(bad.body.fields.priorityReserved, 'slots.errors.priority');

  const ok = await call('/slot-templates', { method: 'POST', cookie: ana, body: base });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  const tpl = ok.body.templates.find((t: any) => t.operationTypeId === impType && t.startTime === '08:00');
  created.push(tpl.id);
  assert.ok(ok.body.sync.created >= 4 * 30, `janelas criadas: ${ok.body.sync.created}`);

  const over = await call('/slot-templates', { method: 'POST', cookie: ana, body: { ...base, startTime: '10:00', endTime: '14:00' } });
  assert.equal(over.status, 409);
  assert.equal(over.body.code, 'slots.errors.overlap');
  // outro tipo no mesmo horário pode
  const exp = await call('/slot-templates', { method: 'POST', cookie: ana, body: { ...base, operationTypeId: expType, weekdays: [1, 2, 3, 4, 5] } });
  assert.equal(exp.status, 201);
  created.push(exp.body.templates.find((t: any) => t.operationTypeId === expType).id);

  const tomorrow = localDay(1);
  let day = (await call(`/slots/day?facilityId=${STS02}&date=${tomorrow}`, { cookie: ana })).body;
  const imp = () => day.slots.filter((s: any) => s.operationTypeId === impType);
  assert.deepEqual(imp().map((s: any) => localHour(s.startsAt)), ['08:00', '09:00', '10:00', '11:00']);
  assert.ok(imp().every((s: any) => s.capacity === 10 && s.priorityReserved === 1));

  // capacidade do modelo muda → janelas futuras acompanham; horário menor → janelas sobrando saem
  const upd = await call(`/slot-templates/${tpl.id}`, { method: 'PATCH', cookie: ana, body: { ...base, facilityId: undefined, endTime: '10:00', capacity: 14 } });
  assert.equal(upd.status, 200, JSON.stringify(upd.body));
  assert.ok(upd.body.sync.updated > 0 && upd.body.sync.removed > 0);
  day = (await call(`/slots/day?facilityId=${STS02}&date=${tomorrow}`, { cookie: ana })).body;
  assert.deepEqual(imp().map((s: any) => [localHour(s.startsAt), s.capacity]), [['08:00', 14], ['09:00', 14]]);
});

test('janela: ajuste à mão, voltar ao modelo, fechar, reabrir, abaixo dos agendados', async () => {
  const tomorrow = localDay(1);
  const day = (await call(`/slots/day?facilityId=${STS02}&date=${tomorrow}`, { cookie: ana })).body;
  const s = day.slots.find((x: any) => x.operationTypeId === impType);

  const cap = await call(`/slots/${s.id}`, { method: 'PATCH', cookie: ana, body: { capacity: 5 } });
  assert.equal(cap.status, 200, JSON.stringify(cap.body));
  assert.equal(cap.body.capacity, 5);
  assert.equal(cap.body.capacityOverride, true);
  assert.equal(cap.body.priorityReserved, 1);
  const reset = await call(`/slots/${s.id}`, { method: 'PATCH', cookie: ana, body: { reset: true } });
  assert.equal(reset.body.capacity, reset.body.templateCapacity, 'voltou ao modelo');
  assert.equal(reset.body.capacityOverride, false);

  assert.equal((await call(`/slots/${s.id}/close`, { method: 'POST', cookie: ana, body: { reason: '' } })).body.fields.reason, 'slots.errors.reason');
  const closed = await call(`/slots/${s.id}/close`, { method: 'POST', cookie: ana, body: { reason: 'Chuva forte' } });
  assert.equal(closed.body.isClosed, true);
  assert.equal(closed.body.effectiveCapacity, 0);
  const open = await call(`/slots/${s.id}/reopen`, { method: 'POST', cookie: ana });
  assert.equal(open.body.isClosed, false);

  // STS01 de amanhã tem agendamentos do seed
  const full = (await call(`/slots/day?facilityId=${STS01}&date=${tomorrow}`, { cookie: ana })).body.slots.find((x: any) => x.booked > 2);
  const below = await call(`/slots/${full.id}`, { method: 'PATCH', cookie: ana, body: { capacity: full.booked - 1 } });
  assert.equal(below.status, 409);
  assert.equal(below.body.code, 'slots.errors.belowBooked');
  const appts = await call(`/slots/${full.id}/appointments`, { cookie: ana });
  assert.equal(appts.body.filter((a: any) => !['cancelled', 'rejected'].includes(a.status)).length, full.booked);
  assert.ok(appts.body[0].reference.startsWith('AG-') && appts.body[0].companyName);

  const note = await call(`/slots/${full.id}/notify`, { method: 'POST', cookie: ana, body: { message: 'Gate com fila, chegue no horário' } });
  assert.equal(note.status, 201, JSON.stringify(note.body));
  assert.ok(note.body.companies >= 1);

  const past = (await call(`/slots/day?facilityId=${STS01}&date=${localDay(0)}`, { cookie: ana })).body.slots.find((x: any) => x.past);
  if (past) assert.equal((await call(`/slots/${past.id}/close`, { method: 'POST', cookie: ana, body: { reason: 'Teste' } })).status, 409, 'janela passada não muda');
});

test('restrições: validação, fechamento por período, cancelamento', async () => {
  const tomorrow = localDay(1);
  const bad = await call('/capacity-constraints', {
    method: 'POST', cookie: ana,
    body: { facilityId: STS02, constraintType: 'company_quota', startsAt: sp(tomorrow, '10:00'), endsAt: sp(tomorrow, '08:00'), reason: 'Cota' },
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.fields.endsAt, 'slots.errors.period');
  assert.equal(bad.body.fields.value, 'validation.required');
  assert.equal(bad.body.fields.companyId, 'validation.required');
  const noReason = await call('/capacity-constraints', {
    method: 'POST', cookie: ana, body: { facilityId: STS02, constraintType: 'closure', startsAt: sp(tomorrow, '08:00'), endsAt: sp(tomorrow, '10:00'), reason: 'x' },
  });
  assert.equal(noReason.body.fields.reason, 'slots.errors.reason');

  const c = await call('/capacity-constraints', {
    method: 'POST', cookie: ana,
    body: { facilityId: STS02, constraintType: 'closure', operationTypeId: impType, startsAt: sp(tomorrow, '08:00'), endsAt: sp(tomorrow, '10:00'), reason: 'Troca do portêiner' },
  });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  constraints.push(c.body.id);
  assert.equal(c.body.affectedSlots, 2);
  let day = (await call(`/slots/day?facilityId=${STS02}&date=${tomorrow}`, { cookie: ana })).body;
  const imp = () => day.slots.filter((s: any) => s.operationTypeId === impType);
  assert.ok(imp().every((s: any) => s.isClosed && s.closureReason === 'Troca do portêiner'));
  assert.ok(day.slots.filter((s: any) => s.operationTypeId === expType).every((s: any) => !s.isClosed), 'só o tipo escolhido');
  assert.ok(day.constraints.some((x: any) => x.id === c.body.id));

  assert.equal((await call(`/capacity-constraints/${c.body.id}/cancel`, { method: 'POST', cookie: ana })).status, 201);
  day = (await call(`/slots/day?facilityId=${STS02}&date=${tomorrow}`, { cookie: ana })).body;
  assert.ok(imp().every((s: any) => !s.isClosed));
  assert.equal((await call(`/capacity-constraints/${c.body.id}/cancel`, { method: 'POST', cookie: ana })).status, 404, 'já cancelada');
});
