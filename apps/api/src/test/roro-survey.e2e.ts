/**
 * Ro-Ro R4 — vistoria e avarias:
 *  - códigos: lista base + do terminal (acrescentar, desativar); modelos por montadora/momento com item condicional;
 *  - vistoria: retoma o rascunho; respostas completas (item escondido não conta), avaria para cada "avaria",
 *    gravidade pelo tamanho, fotos só imagem, assinatura do vistoriador; envio aplica bloqueio de avaria;
 *  - revisão: devolver exige observação; aprovar; laudo em PDF com as imagens;
 *  - casos: avaria em um caso aberto só; encerrar exige reparo; liberar o bloqueio só sem outro caso aberto.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { vinCheckDigit } from '@docka/shared';
import { API, call, login } from './helpers';

const skip = !process.env.DATABASE_ADMIN_URL && 'defina DATABASE_ADMIN_URL';
const F = 'f1111111-0000-0000-0000-000000000003';
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAQACADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDKooorzj7MKKKKAP/Z', 'base64');
let db: Client;
const ck: Record<string, string> = {};
const id: Record<number, string> = {};
let tpl = '';
let ins = '';
let ins2 = '';
const vin = (n: number) => {
  const raw = `9BWS2E000SP${600000 + n}`;
  return raw.slice(0, 8) + vinCheckDigit(raw) + raw.slice(9);
};
const post = (who: string, path: string, body: unknown) => call(path, { method: 'POST', cookie: ck[who], body });
const put = (who: string, path: string, body: unknown) => call(path, { method: 'PUT', cookie: ck[who], body });
async function upload(who: string, path: string, data: Buffer, name: string) {
  const form = new FormData();
  form.append('file', new Blob([data]), name);
  const r = await fetch(API + path, { method: 'POST', headers: { Cookie: ck[who], 'Accept-Language': 'pt-BR' }, body: form });
  return { status: r.status, body: await r.json() };
}

async function purge() {
  const ids = `SELECT id FROM cargo_vehicles WHERE vin LIKE '9BWS2E%'`;
  await db.query(`DELETE FROM roro_inspection_damages WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM roro_damage_cases WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM roro_inspections WHERE vehicle_id IN (${ids})`);
  await db.query(`SET app.allow_purge = 'on'`);
  await db.query(`DELETE FROM vehicle_events WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM vehicle_holds WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM cargo_vehicles WHERE vin LIKE '9BWS2E%'`);
  await db.query(`RESET app.allow_purge`);
  await db.query(`DELETE FROM roro_inspection_templates WHERE name LIKE 'E2E %'`);
  await db.query(`DELETE FROM roro_damage_codes WHERE tenant_id IS NOT NULL AND (code IN ('E2', '99'))`);
}

before(async () => {
  if (skip) return;
  db = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await db.connect();
  await purge();
  ck.sup = await login('roro@docka.dev');
  ck.clerk = await login('conferente@docka.dev');
  ck.surv = await login('vistoria@docka.dev');
  for (const n of [1, 2]) {
    const r = await post('sup', '/roro/vehicles', { facilityId: F, vin: vin(n), unitType: 'car', flow: 'export', make: 'Volkswagen', model: 'Polo', pod: 'BEZEE', keyCount: 1 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    id[n] = r.body.id;
  }
});
after(async () => {
  if (skip) return;
  await purge();
  await db.end();
});

test('códigos e modelos: só com roro.review; código do terminal por cima da lista base; modelo condicional', { skip }, async () => {
  assert.equal((await post('clerk', '/roro/survey/codes', { kind: 'area', code: 'E2', label: { 'pt-BR': 'x' } })).status, 403);
  const c = await post('sup', '/roro/survey/codes', { kind: 'area', code: 'e2', label: { 'pt-BR': 'Engate', es: 'Enganche', en: 'Tow hitch' } });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const e2 = c.body.find((x: any) => x.kind === 'area' && x.code === 'E2');
  assert.deepEqual([e2.system, e2.label.en], [false, 'Tow hitch']);
  const off = await post('sup', '/roro/survey/codes', { kind: 'area', code: '99', label: { 'pt-BR': 'Outra área' }, active: false });
  assert.deepEqual(off.body.filter((x: any) => x.kind === 'area' && x.code === '99').map((x: any) => [x.system, x.active]), [[false, false]]);

  const bad = await post('sup', '/roro/survey/templates', {
    name: 'E2E ruim', items: [{ key: 'b', type: 'text', label: 'B', showIf: { key: 'a', in: ['x'] } }, { key: 'a', type: 'okdamage', label: 'A' }],
  });
  assert.equal(bad.body.fields.items, 'roro.survey.errors.showIfOrder');
  const t = await post('sup', '/roro/survey/templates', {
    name: 'E2E PDI VW', make: 'volkswagen', moments: ['pdi'], items: [
      { key: 'paint', type: 'okdamage', label: 'Pintura' },
      { key: 'keys', type: 'count', label: 'Chaves', min: 0, max: 9 },
      { key: 'radio', type: 'yesno', label: 'Rádio funciona' },
      { key: 'radio_note', type: 'text', label: 'Defeito do rádio', showIf: { key: 'radio', in: ['false'] } },
      { key: 'tip', type: 'text', label: 'Observação', required: false },
    ],
  });
  assert.equal(t.status, 201, JSON.stringify(t.body));
  tpl = t.body.id;
  const sys = await put('sup', '/roro/survey/templates/0e0e0000-0000-0000-0000-00000000aa01', { name: 'Qualquer', items: [{ key: 'a', type: 'text', label: 'a' }] });
  assert.equal(sys.body.code, 'roro.survey.errors.systemTemplate');
});

test('vistoria: modelo da montadora, rascunho retomado, envio completo com avaria, foto e assinatura', { skip }, async () => {
  assert.equal((await post('sup', '/roro/inspections', { vehicleId: id[1], moment: 'xx' })).body.fields.moment, 'validation.required');
  const s = await post('surv', '/roro/inspections', { vehicleId: id[1], moment: 'pdi' });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  ins = s.body.id;
  assert.deepEqual([s.body.templateName, s.body.status, s.body.answers.keys, s.body.canEdit], ['E2E PDI VW', 'draft', 1, true]);
  assert.equal((await post('surv', '/roro/inspections', { vehicleId: id[1], moment: 'pdi' })).body.id, ins, 'retoma o rascunho');
  const dis = await post('surv', '/roro/inspections', { vehicleId: id[2], moment: 'discharge' });
  assert.equal(dis.body.templateName, 'Checklist padrão');
  ins2 = dis.body.id;
  // outro vistoriador não mexe no rascunho de quem começou
  assert.equal((await put('clerk', `/roro/inspections/${ins}/answers`, { answers: { paint: 'ok' } })).status, 403);

  let r = await put('surv', `/roro/inspections/${ins}/answers`, { answers: { paint: 'damage', keys: 2, radio: true, ghost: 'x' } });
  assert.equal(r.body.answers.ghost, undefined, 'só itens do modelo');
  r = await post('surv', `/roro/inspections/${ins}/submit`, {});
  assert.equal(r.body.fields.damages, 'roro.survey.errors.damageMissing', 'item escondido e opcional não contam');
  r = await put('surv', `/roro/inspections/${ins}/answers`, { answers: { paint: 'damage', keys: 2, radio: false } });
  r = await post('surv', `/roro/inspections/${ins}/submit`, {});
  assert.deepEqual([r.body.code, r.body.fields], ['roro.survey.errors.incomplete', { radio_note: 'validation.required' }]);
  await put('surv', `/roro/inspections/${ins}/answers`, { answers: { paint: 'damage', keys: 2, radio: false, radio_note: 'Sem som' } });

  assert.equal((await post('surv', `/roro/inspections/${ins}/damages`, { areaCode: '99', typeCode: '01', sizeCm: 3 })).body.fields.areaCode, 'roro.survey.errors.code');
  assert.equal((await post('surv', `/roro/inspections/${ins}/damages`, { areaCode: '05', typeCode: '01' })).body.fields.severityCode, 'roro.survey.errors.severity');
  r = await post('surv', `/roro/inspections/${ins}/damages`, { areaCode: 'e2', typeCode: '02', sizeCm: '12,5', notes: 'Risco' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual([r.body.damageList[0].areaCode, r.body.damageList[0].severityCode, r.body.damageList[0].sizeCm], ['E2', '3', 12.5]);
  const dmg = r.body.damageList[0].id;
  const pdfUp = await upload('surv', `/roro/inspection-damages/${dmg}/photos`, Buffer.from('%PDF-1.4 x'), 'a.pdf');
  assert.equal(pdfUp.body.fields.file, 'roro.survey.errors.imageOnly');
  const ph = await upload('surv', `/roro/inspection-damages/${dmg}/photos`, JPEG, 'foto.jpg');
  assert.equal(ph.status, 201, JSON.stringify(ph.body));
  const key = ph.body.damageList[0].photos[0].key;
  const img = await fetch(`${API}/roro/inspections/${ins}/file?key=${encodeURIComponent(key)}`, { headers: { Cookie: ck.clerk } });
  assert.deepEqual([img.status, img.headers.get('content-type')], [200, 'image/jpeg']);
  assert.equal((await fetch(`${API}/roro/inspections/${ins2}/file?key=${encodeURIComponent(key)}`, { headers: { Cookie: ck.clerk } })).status, 404, 'foto de outra vistoria');

  assert.equal((await post('surv', `/roro/inspections/${ins}/submit`, {})).body.fields.inspectorSign, 'roro.survey.errors.signature');
  assert.equal((await upload('surv', `/roro/inspections/${ins}/signature/inspector`, JPEG, 'sig.jpg')).body.inspectorSigned, true);
  await upload('surv', `/roro/inspections/${ins}/signature/driver`, JPEG, 'sig.jpg');
  assert.equal((await post('surv', `/roro/inspections/${ins}/submit`, {})).body.fields.driverName, 'validation.required', 'assinatura do motorista pede o nome');
  r = await post('surv', `/roro/inspections/${ins}/submit`, { driverName: 'Marcos', driverDoc: '123' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual([r.body.status, r.body.holdApplied, r.body.canEdit], ['submitted', true, false]);
  const v = (await call(`/roro/vehicles/${id[1]}`, { cookie: ck.sup })).body;
  assert.deepEqual(v.holds, ['damage']);
  assert.equal(v.keyCount, 2, 'contagem de chaves da vistoria vai para o cadastro');
  assert.equal(v.events.find((e: any) => e.type === 'inspected').data.damages, 1);
  assert.equal((await post('surv', `/roro/inspections/${ins}/damages`, { areaCode: '05', typeCode: '01', sizeCm: 3 })).body.code, 'roro.survey.errors.notDraft');
});

test('revisão: devolver com observação, reenviar, aprovar; laudo com imagens', { skip }, async () => {
  assert.equal((await post('surv', `/roro/inspections/${ins}/review`, { decision: 'approve' })).status, 403);
  assert.equal((await post('sup', `/roro/inspections/${ins}/review`, { decision: 'return' })).body.fields.notes, 'roro.survey.errors.returnNotes');
  let r = await post('sup', `/roro/inspections/${ins}/review`, { decision: 'return', notes: 'Foto do risco mais de perto' });
  assert.deepEqual([r.body.status, r.body.returnedCount, r.body.reviewNotes], ['draft', 1, 'Foto do risco mais de perto']);
  await upload('surv', `/roro/inspection-damages/${r.body.damageList[0].id}/photos`, JPEG, 'perto.jpg');
  r = await post('surv', `/roro/inspections/${ins}/submit`, { driverName: 'Marcos' });
  assert.equal(r.body.status, 'submitted');
  r = await post('sup', `/roro/inspections/${ins}/review`, { decision: 'approve' });
  assert.deepEqual([r.body.status, r.body.reviewedBy], ['approved', 'Renata Prado (Ro-Ro)']);
  assert.equal((await post('sup', `/roro/inspections/${ins}/review`, { decision: 'approve' })).body.code, 'roro.survey.errors.notSubmitted');
  const pdf = await fetch(`${API}/roro/inspections/${ins}/report.pdf`, { headers: { Cookie: ck.clerk } });
  const buf = Buffer.from(await pdf.arrayBuffer());
  assert.equal(buf.subarray(0, 5).toString(), '%PDF-');
  assert.equal(buf.toString('latin1').split('/DCTDecode').length - 1, 4, '2 fotos + 2 assinaturas');
  const list = (await call(`/roro/inspections?facilityId=${F}&q=${vin(1).slice(-6)}`, { cookie: ck.clerk })).body;
  assert.deepEqual(list.map((x: any) => [x.number, x.damages]), [[r.body.number, 1]]);
  const k = (await call(`/roro/inspections/kpis?facilityId=${F}&make=volkswagen`, { cookie: ck.clerk })).body;
  assert.ok(k.inspections >= 1 && k.withDamage >= 1 && k.byArea.some((a: any) => a.code === 'E2'));
});

test('casos de avaria: um caso por avaria, reparo obrigatório, bloqueio só sai sem outro caso aberto', { skip }, async () => {
  const d = (await call(`/roro/inspections/${ins}`, { cookie: ck.sup })).body.damageList[0].id;
  assert.equal((await post('clerk', '/roro/damage-cases', { vehicleId: id[1], description: 'x x x' })).status, 403);
  const c1 = await post('surv', '/roro/damage-cases', { vehicleId: id[1], description: 'Polir o risco', damageIds: [d] });
  assert.equal(c1.status, 201, JSON.stringify(c1.body));
  assert.match(c1.body.number, /^AV\d{2}-\d{6}$/);
  assert.deepEqual([c1.body.damages.length, c1.body.damageHold], [1, true]);
  assert.equal((await post('surv', '/roro/damage-cases', { vehicleId: id[1], description: 'De novo', damageIds: [d] })).body.fields.damageIds, 'roro.survey.errors.damageInCase');
  assert.equal((await post('surv', '/roro/damage-cases', { vehicleId: id[2], description: 'Outro carro', damageIds: [d] })).body.fields.damageIds, 'catalog.invalidRef');
  const c2 = await post('surv', '/roro/damage-cases', { vehicleId: id[1], description: 'Rádio sem som' });

  const patch = (who: string, cid: string, body: unknown) => call(`/roro/damage-cases/${cid}`, { method: 'PATCH', cookie: ck[who], body });
  assert.equal((await patch('surv', c1.body.id, { status: 'closed' })).body.fields.repair, 'roro.survey.errors.repairRequired');
  let r = await patch('surv', c1.body.id, { status: 'in_repair', parts: [{ code: 'P-1', description: 'Massa de polir', qty: '0,5' }] });
  assert.deepEqual([r.body.status, r.body.parts], ['in_repair', [{ code: 'P-1', description: 'Massa de polir', qty: 0.5 }]]);
  assert.equal((await patch('surv', c1.body.id, { status: 'open' })).body.fields.status, 'roro.survey.errors.caseBack');
  r = await patch('surv', c1.body.id, { repair: 'Polido', status: 'closed', releaseHold: true });
  assert.equal(r.body.fields.releaseHold, 'roro.survey.errors.otherCases');
  assert.match(r.body.message, new RegExp(c2.body.number));
  await patch('surv', c2.body.id, { repair: 'Fusível trocado', status: 'closed' });
  r = await patch('surv', c1.body.id, { repair: 'Polido', status: 'closed', releaseHold: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.status, r.body.releasedHold, r.body.damageHold, r.body.parts.length], ['closed', true, false, 1], 'PATCH sem peças mantém as peças');
  assert.equal((await patch('surv', c1.body.id, { repair: 'x' })).body.code, 'roro.survey.errors.caseClosed');
  const v = (await call(`/roro/vehicles/${id[1]}`, { cookie: ck.sup })).body;
  assert.deepEqual(v.holds, []);
  assert.deepEqual(v.events.filter((e: any) => e.type === 'repair').map((e: any) => e.data.action).slice(0, 3), ['closed', 'closed', 'in_repair']);
});
