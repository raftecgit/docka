/**
 * Gate: identificação (referência, QR, placa), checagens na hora, entrada, saída, ressalva, balcão, recusa, movimentos.
 * Cria os próprios agendamentos na janela da hora atual do STS01.
 */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { isContainerNumber } from '@docka/shared';
import { call, login, STS01 } from './helpers';

const TZ = 'America/Sao_Paulo';
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });
const JOAO = 'd0000000-0000-0000-0000-000000000001';
const GATE_IN = 'a0000000-0000-0000-0000-000000000001';
const GATE_OUT = 'a0000000-0000-0000-0000-000000000002';
/** Contêiner novo a cada rodada (dígito verificador válido). */
function freshBox(prefix: string) {
  const base = prefix + String(Math.floor(Math.random() * 1e6)).padStart(6, '0');
  for (let d = 0; d < 10; d++) if (isContainerNumber(base + d)) return base + d;
  return freshBox(prefix);
}
const IMPORT_BOX = freshBox('MSKU');
const EXPORT_BOX = freshBox('MSCU');
const YARD_SEAL = `ML${String(Date.now()).slice(-6)}`;

let ana = '';
let carlos = '';
let alfa = '';
let truck = '';
const ops: Record<string, string> = {};

before(async () => {
  ana = await login('ana@docka.dev', { facilityId: STS01 });
  carlos = await login('carlos@docka.dev');
  alfa = (await call('/catalog-options/companies?type=trucking', { cookie: ana })).body.find((c: any) => c.label === 'Transportadora Alfa').id;
  for (const o of (await call('/catalog-options/operation_types', { cookie: ana })).body) ops[o.label.match(/\((\w+)\)$/)[1]] = o.id;
  truck = (await call(`/appointments/resources?companyId=${alfa}`, { cookie: ana })).body.vehicles.find((v: any) => v.label === 'GHN5C45').id;
  // o contêiner de importação "descarregado do navio": no pátio, com lacre (como viria do TOS)
  if (process.env.DATABASE_ADMIN_URL) {
    const db = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
    await db.connect();
    await db.query(
      `INSERT INTO yard_inventory (tenant_id, facility_id, container_number, iso_type, is_full, status, seal_number, arrived_at)
       VALUES ('11111111-1111-1111-1111-111111111111', $1, $2, '45G1', true, 'import_full', $3, now() - interval '1 day')`,
      [STS01, IMPORT_BOX, YARD_SEAL],
    );
    await db.end();
  }
});

/** Agendamento na janela que está acontecendo agora (prioritário, para não depender de vaga). */
async function bookNow(op: string, items: unknown[]) {
  const av = (await call(`/appointments/availability?facilityId=${STS01}&operationTypeId=${ops[op]}&date=${today()}&companyId=${alfa}&priority=true`, { cookie: ana })).body as any[];
  const now = Date.now();
  const slot = av.find((s) => Date.parse(s.startsAt) <= now + 30 * 60000 && Date.parse(s.endsAt) > now && !s.reason);
  if (!slot) return null;
  const r = await call('/appointments', {
    method: 'POST', cookie: ana,
    body: { facilityId: STS01, operationTypeId: ops[op], companyId: alfa, driverId: JOAO, vehicleId: truck, slotId: slot.slotId, isPriority: true, items },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}

test('pistas, fila e movimentos', async () => {
  const lanes = (await call(`/gate/lanes?facilityId=${STS01}`, { cookie: carlos })).body;
  assert.ok(lanes.some((l: any) => l.id === GATE_IN && l.direction === 'in'));
  assert.ok(lanes.some((l: any) => l.id === GATE_OUT && l.direction === 'out'));
  const q = await call(`/gate/queue?facilityId=${STS01}&stage=out`, { cookie: carlos });
  assert.equal(q.status, 200);
  assert.ok(q.body.length > 0, 'caminhões no pátio');
  const act = (await call(`/gate/activity?facilityId=${STS01}`, { cookie: carlos })).body;
  assert.ok(act.stats.in > 0 && act.recent.length > 0);
  assert.equal((await call('/gate/identify', { method: 'POST', cookie: carlos, body: { facilityId: STS01, code: 'AG-999999' } })).status, 404);
  const bruno = await login('bruno@docka.dev');
  assert.deepEqual((await call(`/gate/lanes?facilityId=${STS01}`, { cookie: bruno })).body, [], 'outro cliente não vê as pistas');
});

test('importação: identifica, entra, sai com o contêiner certo', async (t) => {
  const a = await bookNow('IMP_FULL', [{ containerNumber: IMPORT_BOX }]);
  if (!a) return t.skip('sem janela de importação acontecendo agora');
  const v = (await call('/gate/identify', { method: 'POST', cookie: carlos, body: { facilityId: STS01, code: a.reference.toLowerCase() } })).body;
  assert.equal(v.stage, 'in');
  assert.equal(v.visitStatus, 'pre_gate');
  assert.ok(v.checks.some((c: any) => c.key.startsWith('gate.time.')), 'pontualidade');
  assert.ok(v.items.every((i: any) => !i.read), 'entra vazio para retirar');
  assert.equal((await call(`/appointments/${a.id}`, { cookie: ana })).body.status, 'arrived');
  // identificar de novo devolve a mesma visita
  assert.equal((await call('/gate/identify', { method: 'POST', cookie: carlos, body: { facilityId: STS01, code: a.reference } })).body.visitId, v.visitId);

  const wrongLane = await call(`/gate/visits/${v.visitId}/gate-in`, { method: 'POST', cookie: ana, body: { laneId: GATE_OUT, override: { reason: 'Teste de pista errada' } } });
  assert.equal(wrongLane.status, 409, 'pista de saída não serve, nem com ressalva');
  assert.ok(wrongLane.body.details.some((c: any) => c.key === 'gate.lane.needEntry'));

  const inn = await call(`/gate/visits/${v.visitId}/gate-in`, { method: 'POST', cookie: carlos, body: { laneId: GATE_IN } });
  assert.equal(inn.status, 201, JSON.stringify(inn.body));
  assert.equal(inn.body.visit.visitStatus, 'in_yard');
  assert.equal(inn.body.visit.stage, 'out');
  assert.equal((await call(`/appointments/${a.id}`, { cookie: ana })).body.status, 'in_process');
  const yardQ = (await call(`/gate/queue?facilityId=${STS01}&stage=out`, { cookie: carlos })).body;
  assert.ok(yardQ.some((x: any) => x.visitId === v.visitId));

  // saída: confere contêiner e lacre do pátio
  const out = (await call(`/gate/visits/${v.visitId}?laneId=${GATE_OUT}`, { cookie: carlos })).body;
  const item = out.items[0];
  assert.equal(item.read, true);
  if (process.env.DATABASE_ADMIN_URL) assert.equal(item.sealExpected, YARD_SEAL, 'lacre do pátio');
  const wrong = await call(`/gate/visits/${v.visitId}/check`, { method: 'POST', cookie: carlos, body: { laneId: GATE_OUT, items: [{ itemId: item.itemId, containerRead: 'MSKU7654328', sealRead: 'X1' }] } });
  const keys = wrong.body.checks.filter((c: any) => c.level === 'error').map((c: any) => c.key);
  assert.ok(keys.includes('gate.container.mismatch'), keys.join(','));
  if (process.env.DATABASE_ADMIN_URL) assert.ok(keys.includes('gate.seal.mismatch'), keys.join(','));
  assert.equal(wrong.body.verdict, 'blocked');
  const ok = await call(`/gate/visits/${v.visitId}/gate-out`, {
    method: 'POST', cookie: carlos,
    body: { laneId: GATE_OUT, items: [{ itemId: item.itemId, containerRead: IMPORT_BOX, sealRead: item.sealExpected, damages: ['door'] }] },
  });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.visit.visitStatus, 'completed');
  assert.equal(ok.body.eirs.length, 1, 'EIR de saída');
  assert.match(ok.body.eirs[0], /^EIR \d{4}-\d{5}$/);
  const appt = (await call(`/appointments/${a.id}`, { cookie: ana })).body;
  assert.equal(appt.status, 'completed');
  assert.ok(appt.events.some((e: any) => e.source === 'gate'), 'histórico com origem gate');
});

test('exportação: QR, lacre, balança × VGM e ressalva do supervisor', async (t) => {
  const a = await bookNow('EXP_FULL', [{ containerNumber: EXPORT_BOX, bookingNumber: 'LAZ612001', sealNumber: 'SL123456', vgmKg: 25000, isoType: '22G1' }]);
  if (!a) return t.skip('sem janela de exportação acontecendo agora');
  const v = (await call('/gate/identify', { method: 'POST', cookie: carlos, body: { facilityId: STS01, code: `DOCKA:${a.qrToken}` } })).body;
  assert.equal(v.method, 'qr_scan');
  const it = v.items[0];
  assert.equal(it.read, true);
  assert.equal(it.weigh, true);
  assert.equal(it.sealExpected, 'SL123456');
  assert.equal(it.vgmKg, 25000);

  const body = (scale: number, seal: string) => ({ laneId: GATE_IN, items: [{ itemId: it.itemId, containerRead: EXPORT_BOX, sealRead: seal, scaleKg: scale }] });
  const bad = (await call(`/gate/visits/${v.visitId}/check`, { method: 'POST', cookie: carlos, body: body(30000, 'SL123456') })).body;
  assert.ok(bad.checks.some((c: any) => c.key === 'gate.vgm.diverges' && c.level === 'error'));
  const good = (await call(`/gate/visits/${v.visitId}/check`, { method: 'POST', cookie: carlos, body: body(25600, 'SL123456') })).body;
  assert.ok(good.checks.some((c: any) => c.key === 'gate.vgm.ok'), 'dentro dos 5%');

  const blocked = await call(`/gate/visits/${v.visitId}/gate-in`, { method: 'POST', cookie: carlos, body: body(30000, 'SL123456') });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, 'gate.errors.blocked');
  const noPerm = await call(`/gate/visits/${v.visitId}/gate-in`, { method: 'POST', cookie: carlos, body: { ...body(30000, 'SL123456'), override: { reason: 'Balança com defeito' } } });
  assert.equal(noPerm.status, 403, 'operador sem gate.override');
  const sup = await call(`/gate/visits/${v.visitId}/gate-in`, { method: 'POST', cookie: ana, body: { ...body(30000, 'SL123456'), override: { reason: 'Balança com defeito, pesagem no pátio' } } });
  assert.equal(sup.status, 201, JSON.stringify(sup.body));
  assert.equal(sup.body.eirs.length, 1);
  const act = (await call(`/gate/activity?facilityId=${STS01}`, { cookie: carlos })).body;
  assert.ok(act.recent.some((e: any) => e.reference === a.reference && e.kind === 'in' && e.overridden), 'movimento com ressalva');
  // sai vazio
  const out = await call(`/gate/visits/${v.visitId}/gate-out`, { method: 'POST', cookie: carlos, body: { laneId: GATE_OUT } });
  assert.equal(out.status, 201, JSON.stringify(out.body));
  assert.equal(out.body.eirs.length, 0);
});

test('balcão e recusa', async (t) => {
  const a = await bookNow('IMP_FULL', [{ containerNumber: freshBox('TCLU') }]);
  if (!a) return t.skip('sem janela agora');
  const v = (await call('/gate/identify', { method: 'POST', cookie: carlos, body: { facilityId: STS01, code: a.reference } })).body;
  const c = await call(`/gate/visits/${v.visitId}/counter`, { method: 'POST', cookie: carlos, body: { laneId: GATE_IN, counterType: 'customs', reason: 'Conferir DI' } });
  assert.equal(c.body.visitStatus, 'troubled');
  const q = (await call(`/gate/queue?facilityId=${STS01}&stage=in`, { cookie: carlos })).body.find((x: any) => x.visitId === v.visitId);
  assert.equal(q.flagKey, 'counter');
  assert.equal((await call(`/gate/visits/${v.visitId}/reject`, { method: 'POST', cookie: carlos, body: { laneId: GATE_IN, reason: '' } })).status, 400);
  const r = await call(`/gate/visits/${v.visitId}/reject`, { method: 'POST', cookie: carlos, body: { laneId: GATE_IN, reason: 'Documento da carga não confere' } });
  assert.equal(r.body.visitStatus, 'rejected');
  assert.equal((await call(`/appointments/${a.id}`, { cookie: ana })).body.status, 'rejected');
  const again = await call('/gate/identify', { method: 'POST', cookie: carlos, body: { facilityId: STS01, code: a.reference } });
  assert.equal(again.status, 409);
  assert.equal(again.body.code, 'gate.errors.appointmentStatus');
});
