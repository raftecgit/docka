/**
 * Visitas de navios: cadastro, fases, trava, armadores (VSA), atracação, conflitos e regra do gate.
 */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, login, STS01 } from './helpers';

let ana = '';
let carlos = '';
let bruno = '';
const n = `${Date.now()}`.slice(-5);
const H = 3600000;
const at = (hours: number) => new Date(Date.now() + hours * H).toISOString();
const BERCO1 = 'a0000000-0000-0000-0000-0000000000c1';
const AURORA = 'fe000000-0000-0000-0000-000000000001';

before(async () => {
  ana = await login('ana@docka.dev', { facilityId: STS01 });
  carlos = await login('carlos@docka.dev');
  bruno = await login('bruno@docka.dev');
});

test('lista: abas por fase, período e busca; plano de atracação', async () => {
  const r = await call(`/vessel-visits?tab=all&facilityId=${STS01}&from=${encodeURIComponent(at(-24 * 10))}&to=${encodeURIComponent(at(24 * 10))}`, { cookie: ana });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.counts.all >= 4);
  assert.ok(r.body.counts.atBerth >= 1);
  const work = (await call('/vessel-visits?tab=atBerth&q=aurora', { cookie: ana })).body.items;
  assert.ok(work.some((v: any) => v.visitRef === 'MSCA451S' && v.quay === 'BERCO-1'));
  const plan = await call(`/vessel-visits/berth-plan?facilityId=${STS01}&from=${encodeURIComponent(at(-48))}&to=${encodeURIComponent(at(24 * 7))}`, { cookie: ana });
  assert.deepEqual(plan.body.quays.map((q: any) => q.code), ['BERCO-1', 'BERCO-2']);
  assert.ok(plan.body.bars.some((b: any) => b.visitRef === 'MSCA451S' && b.actual));
  assert.equal((await call('/vessel-visits', { cookie: carlos })).status, 200, 'operador de gate consulta');
  assert.equal((await call('/vessel-visits', { method: 'POST', cookie: carlos, body: {} })).status, 403, 'mas não altera');
  assert.ok((await call('/vessel-visits?tab=all', { cookie: bruno })).body.items.every((v: any) => v.facilityCode !== 'STS01'), 'outro cliente não vê');
});

test('criar visita: validação, ordem dos horários, referência única', async () => {
  const bad = await call('/vessel-visits', {
    method: 'POST', cookie: ana, lang: 'en',
    body: { facilityId: STS01, vesselId: AURORA, visitRef: '', voyageOut: '', eta: at(48), etd: at(40) },
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.fields.visitRef, 'validation.required');
  assert.equal(bad.body.fields.etd, 'visits.errors.order');

  const body = {
    facilityId: STS01, vesselId: AURORA, visitRef: `msca${n}s`, voyageIn: `${n}N`, voyageOut: `${n}S`, classification: 'deepsea',
    eta: at(24 * 9), etb: at(24 * 9 + 3), etd: at(24 * 10), beginReceiveAt: at(24 * 3), dryCutoffAt: at(24 * 8),
  };
  const v = await call('/vessel-visits', { method: 'POST', cookie: ana, body });
  assert.equal(v.status, 201, JSON.stringify(v.body));
  assert.equal(v.body.visitRef, `MSCA${n}S`, 'referência em maiúsculas');
  assert.equal(v.body.phase, 'created');
  assert.equal(v.body.gate[0].checks.export_dry, 'beforeBeginReceive', 'recebimento ainda não abriu');
  assert.equal(v.body.gate[0].windows.reeferCutoffAt, v.body.gate[0].windows.dryCutoffAt, 'reefer sem data usa o cutoff seco');

  const dup = await call('/vessel-visits', { method: 'POST', cookie: ana, body: { ...body, voyageOut: `X${n}` } });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.fields.visitRef, 'visits.errors.duplicateRef');
  const dupVoy = await call('/vessel-visits', { method: 'POST', cookie: ana, body: { ...body, visitRef: `OTHER${n}` } });
  assert.equal(dupVoy.body.fields.voyageOut, 'visits.errors.duplicateVoyage');

  // edição parcial respeita a ordem com o que já está gravado
  const late = await call(`/vessel-visits/${v.body.id}`, { method: 'PATCH', cookie: ana, body: { etd: at(24 * 8) } });
  assert.equal(late.body.fields.etd, 'visits.errors.order');
  const open = await call(`/vessel-visits/${v.body.id}`, { method: 'PATCH', cookie: ana, body: { beginReceiveAt: at(-1) } });
  assert.equal(open.body.gate[0].checks.export_dry, null, 'recebimento aberto');
});

test('fases: fluxo permitido, horários reais e bloqueio do gate', async () => {
  const v = (await call('/vessel-visits', {
    method: 'POST', cookie: ana,
    body: { facilityId: STS01, vesselId: AURORA, visitRef: `PH${n}`, voyageOut: `PH${n}`, eta: at(2), etd: at(30), beginReceiveAt: at(-48), dryCutoffAt: at(10) },
  })).body;
  const skip = await call(`/vessel-visits/${v.id}/phase`, { method: 'POST', cookie: ana, lang: 'es', body: { phase: 'working' } });
  assert.equal(skip.status, 409);
  assert.equal(skip.body.code, 'visits.errors.phase');
  for (const p of ['inbound', 'arrived', 'working']) {
    const r = await call(`/vessel-visits/${v.id}/phase`, { method: 'POST', cookie: ana, body: { phase: p } });
    assert.equal(r.body.phase, p);
  }
  const working = (await call(`/vessel-visits/${v.id}`, { cookie: ana })).body;
  assert.ok(working.ata && working.times.startWorkAt, 'chegada e início preenchidos com agora');
  assert.equal(working.gate[0].checks.export_dry, null, 'em operação ainda recebe');
  const done = await call(`/vessel-visits/${v.id}/phase`, { method: 'POST', cookie: ana, body: { phase: 'complete' } });
  assert.equal(done.body.gate[0].checks.export_dry, 'phaseBlocked', 'operação concluída: gate não recebe');
  const back = await call(`/vessel-visits/${v.id}/phase`, { method: 'POST', cookie: ana, body: { phase: 'working' } });
  assert.equal(back.body.phase, 'working', 'pode voltar um passo');

  const lockNoReason = await call(`/vessel-visits/${v.id}/lock`, { method: 'POST', cookie: ana, body: { locked: true } });
  assert.equal(lockNoReason.body.fields.reason, 'validation.required');
  const locked = await call(`/vessel-visits/${v.id}/lock`, { method: 'POST', cookie: ana, body: { locked: true, reason: 'Navio em quarentena' } });
  assert.equal(locked.body.isLocked, true);
  assert.equal(locked.body.gate[0].checks.export_dry, 'locked');
  assert.equal(locked.body.gate[0].checks.import_delivery, 'beforeBeginDelivery', 'trava não afeta retirada de importação (sem data, segue fechada)');
  const un = await call(`/vessel-visits/${v.id}/lock`, { method: 'POST', cookie: ana, body: { locked: false } });
  assert.equal(un.body.lockReason, null);
  const hist = await call(`/vessel-visits/${v.id}/history`, { cookie: ana });
  assert.ok(hist.body.some((h: any) => h.changes.some((c: any) => c.field === 'phase' && c.after === 'working')));
});

test('armadores (VSA): exceção de cutoff por armador', async () => {
  const opts = (await call('/catalog-options/companies?type=shipping_line', { cookie: ana })).body;
  const azul = opts.find((o: any) => o.label === 'Linha Azul');
  const sul = opts.find((o: any) => o.label === 'Atlântico Sul');
  const v = (await call('/vessel-visits', {
    method: 'POST', cookie: ana,
    body: { facilityId: STS01, vesselId: AURORA, visitRef: `VS${n}`, voyageOut: `VS${n}`, shippingLineId: azul.id, eta: at(48), etd: at(72), beginReceiveAt: at(-48), dryCutoffAt: at(24) },
  })).body;
  const r = await call(`/vessel-visits/${v.id}/lines`, {
    method: 'PUT', cookie: ana,
    body: { lines: [{ lineCompanyId: azul.id, outVoyage: 'AZ1S' }, { lineCompanyId: sul.id, outVoyage: 'AS1S', dryCutoffAt: at(-1) }] },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const g = Object.fromEntries(r.body.gate.map((x: any) => [x.lineName, x.checks.export_dry]));
  assert.deepEqual(g, { 'Atlântico Sul': 'afterCutoff', 'Linha Azul': null }, 'cada armador com seu cutoff');
  const twice = await call(`/vessel-visits/${v.id}/lines`, { method: 'PUT', cookie: ana, body: { lines: [{ lineCompanyId: azul.id }, { lineCompanyId: azul.id }] } });
  assert.equal(twice.body.fields.lines, 'visits.errors.lineTwice');
  const notLine = await call(`/vessel-visits/${v.id}/lines`, { method: 'PUT', cookie: ana, body: { lines: [{ lineCompanyId: (await call('/catalog-options/companies?type=trucking', { cookie: ana })).body[0].id }] } });
  assert.equal(notLine.body.fields.lines, 'catalog.invalidRef', 'só armadores');
});

test('atracação: berço da instalação, cabeços e conflito com outro navio', async () => {
  const v = (await call('/vessel-visits', {
    method: 'POST', cookie: ana,
    body: { facilityId: STS01, vesselId: AURORA, visitRef: `BT${n}`, voyageOut: `BT${n}`, eta: at(-20), etd: at(20) },
  })).body;
  const wrong = await call(`/vessel-visits/${v.id}/berthings`, {
    method: 'PUT', cookie: ana, body: { berthings: [{ quayAreaId: 'a0000000-0000-0000-0000-000000000001', sequence: 1 }] },
  });
  assert.equal(wrong.body.fields.berthings, 'visits.errors.quay', 'gate não é berço');
  // mesmo berço e cabeços da MSC AURORA 451S (atracada agora nos cabeços 3–17)
  const r = await call(`/vessel-visits/${v.id}/berthings`, {
    method: 'PUT', cookie: ana,
    body: { berthings: [{ quayAreaId: BERCO1, sequence: 1, sideTo: 'starboard', bollardFore: 10, bollardAft: 19, berthEta: at(-2), berthEtd: at(6) }] },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.berthings[0].quayCode, 'BERCO-1');
  assert.ok(r.body.conflicts.some((c: any) => c.otherVisitRef === 'MSCA451S'), 'avisa o conflito');
  const moved = await call(`/vessel-visits/${v.id}/berthings`, {
    method: 'PUT', cookie: ana,
    body: { berthings: [{ quayAreaId: BERCO1, sequence: 1, bollardFore: 18, bollardAft: 20, berthEta: at(-2), berthEtd: at(6) }] },
  });
  assert.equal(moved.body.conflicts.length, 0, 'cabeços livres: sem conflito');
  const order = await call(`/vessel-visits/${v.id}/berthings`, { method: 'PUT', cookie: ana, body: { berthings: [{ quayAreaId: BERCO1, sequence: 1, berthEta: at(5), berthEtd: at(2) }] } });
  assert.equal(order.body.fields['berthings'] ?? order.body.fields['berthings.0.berthEtd'] ?? Object.values(order.body.fields)[0], 'visits.errors.order');
  // cancelar visita sem bookings
  const c = await call(`/vessel-visits/${v.id}/phase`, { method: 'POST', cookie: ana, body: { phase: 'canceled' } });
  assert.equal(c.body.phase, 'canceled');
});
