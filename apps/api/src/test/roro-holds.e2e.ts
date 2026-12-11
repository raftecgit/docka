/**
 * Ro-Ro R5 — painel de bloqueios:
 *  - achar por lista (VIN, últimos dígitos, BL), aplicar e liberar em lote: cada item conferido sozinho (o que falha não desfaz os outros);
 *  - aplicar exige a permissão do tipo; liberar só os tipos que o usuário pode; aduaneiro exige documento; liberar exige documento ou justificativa;
 *  - resumo por tipo, filtros e exportação;
 *  - importação descarregada sem desembaraço recebe o bloqueio aduaneiro sozinha.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { vinCheckDigit } from '@docka/shared';
import { API, call, login, T1 } from './helpers';

const skip = !process.env.DATABASE_ADMIN_URL && 'defina DATABASE_ADMIN_URL';
const F = 'f1111111-0000-0000-0000-000000000003';
const VISIT = '7e0e2e00-0000-0000-0000-00000000f605';
let db: Client;
const ck: Record<string, string> = {};
const id: Record<number, string> = {};
const vin = (n: number) => {
  const raw = `LGXH5E000SP${500000 + n}`;
  return raw.slice(0, 8) + vinCheckDigit(raw) + raw.slice(9);
};
const post = (who: string, path: string, body: unknown) => call(path, { method: 'POST', cookie: ck[who], body });

async function purge() {
  const ids = `SELECT id FROM cargo_vehicles WHERE vin LIKE 'LGXH5E%'`;
  await db.query(`DELETE FROM roro_tally WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM roro_ramp_ops WHERE vessel_visit_id = $1`, [VISIT]);
  await db.query(`SET app.allow_purge = 'on'`);
  await db.query(`DELETE FROM vehicle_events WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM vehicle_holds WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM cargo_vehicles WHERE vin LIKE 'LGXH5E%'`);
  await db.query(`RESET app.allow_purge`);
  await db.query(`DELETE FROM vessel_visits WHERE id = $1`, [VISIT]);
}

before(async () => {
  if (skip) return;
  db = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await db.connect();
  await purge();
  await db.query(
    `INSERT INTO vessel_visits (id, tenant_id, facility_id, vessel_id, visit_ref, voyage_in, voyage_out, phase, eta, etd)
     VALUES ($1, $2, $3, 'fe000000-0000-0000-0000-000000000302', 'E2EHLD' || to_char(now(), 'SSMS'), '905N', '905S', 'created', now(), now() + interval '1 day')`,
    [VISIT, T1, F],
  );
  ck.sup = await login('roro@docka.dev');
  ck.clerk = await login('conferente@docka.dev');
  ck.surv = await login('vistoria@docka.dev');
  for (const n of [1, 2, 3, 4]) {
    const r = await post('sup', '/roro/vehicles', {
      facilityId: F, vin: vin(n), unitType: 'car', flow: n === 3 ? 'export' : 'import', make: 'BYD', pod: n === 3 ? 'BEZEE' : 'BRSSZ',
      blBooking: n <= 2 ? 'BLE2EH-01' : null, vesselVisitId: n === 4 ? VISIT : null,
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    id[n] = r.body.id;
  }
});
after(async () => {
  if (skip) return;
  await purge();
  await db.end();
});

test('achar por lista, aplicar em lote: item a item, com a permissão do tipo', { skip }, async () => {
  const res = await post('clerk', '/roro/holds/resolve', { facilityId: F, text: `bleh2-01x\n${vin(3).slice(-6)}; bLE2EH-01 , ${vin(1)}` });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.deepEqual(res.body.found.map((x: any) => [x.vin, x.by]).sort(), [[vin(1), 'bl'], [vin(2), 'bl'], [vin(3), 'tail']].sort());
  assert.deepEqual(res.body.notFound, ['BLEH2-01X']);

  assert.equal((await post('clerk', '/roro/holds/bulk-apply', { facilityId: F, vehicleIds: [id[1]], holdType: 'line', reason: 'Frete' })).status, 403);
  assert.equal((await post('surv', '/roro/holds/bulk-apply', { facilityId: F, vehicleIds: [id[1]], holdType: 'line', reason: 'Frete' })).status, 403);
  await post('sup', `/roro/vehicles/${id[2]}/holds`, { holdType: 'line', reason: 'Antes' });
  const r = await post('sup', '/roro/holds/bulk-apply', { facilityId: F, vehicleIds: [id[1], id[2], id[3]], holdType: 'line', reason: 'Frete a pagar' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.ok.map((x: any) => x.vin).sort(), [vin(1), vin(3)].sort());
  assert.equal(r.body.failed.length, 1);
  assert.equal(r.body.failed[0].vin, vin(2));
  assert.match(r.body.failed[0].message, /já/i);
  await post('sup', '/roro/holds/bulk-apply', { facilityId: F, vehicleIds: [id[1]], holdType: 'damage', reason: 'Risco' });
  await post('sup', '/roro/holds/bulk-apply', { facilityId: F, vehicleIds: [id[1]], holdType: 'customs', reason: 'Sem DI' });
  const other = await post('sup', '/roro/holds/bulk-apply', { facilityId: F, vehicleIds: ['00000000-0000-0000-0000-000000000001'], holdType: 'line', reason: 'x x x' });
  assert.equal(other.body.fields.vehicleIds, 'catalog.invalidRef');
});

test('painel: filtros, resumo por tipo e exportação', { skip }, async () => {
  const p = (await call(`/roro/holds?facilityId=${F}&q=BLE2EH-01`, { cookie: ck.clerk })).body;
  assert.deepEqual(p.rows.map((h: any) => `${h.vin.slice(-2)}:${h.type}`).sort(), [`${vin(1).slice(-2)}:customs`, `${vin(1).slice(-2)}:damage`, `${vin(1).slice(-2)}:line`, `${vin(2).slice(-2)}:line`].sort());
  assert.equal(p.rows[0].appliedBy, 'Renata Prado (Ro-Ro)');
  const line = p.summary.find((s: any) => s.type === 'line');
  assert.ok(line.active >= 3 && line.appliedToday >= 3 && line.oldestAt);
  const tail = (await call(`/roro/holds?facilityId=${F}&q=${vin(3).slice(-6)}&type=line`, { cookie: ck.clerk })).body;
  assert.deepEqual([tail.total, tail.rows[0].flow], [1, 'export']);
  const csv = await fetch(`${API}/roro/holds/export?facilityId=${F}&q=BLE2EH-01&format=csv`, { headers: { Cookie: ck.clerk, 'Accept-Language': 'pt-BR' } });
  const text = await csv.text();
  assert.match(csv.headers.get('content-type') ?? '', /text\/csv/);
  assert.ok(text.includes(vin(1)) && text.includes('Bloqueio') && text.split('\r\n').length === 6, text);
  const x = await fetch(`${API}/roro/holds/export?facilityId=${F}&q=BLE2EH-01`, { headers: { Cookie: ck.clerk } });
  assert.equal(Buffer.from(await x.arrayBuffer()).subarray(0, 2).toString(), 'PK');
});

test('liberar em lote: justificativa, documento aduaneiro e só os tipos permitidos', { skip }, async () => {
  const held = (await call(`/roro/holds?facilityId=${F}&q=BLE2EH-01`, { cookie: ck.sup })).body.rows;
  const ids = held.map((h: any) => h.id);
  assert.equal((await post('surv', '/roro/holds/bulk-release', { facilityId: F, holdIds: ids })).body.fields.notes, 'roro.holds.errors.justify');
  // vistoriadora só libera avaria
  const s = await post('surv', '/roro/holds/bulk-release', { facilityId: F, holdIds: ids, notes: 'Reparado' });
  assert.deepEqual(s.body.ok.length, 1);
  assert.equal(s.body.failed.length, 3);
  assert.ok(s.body.failed.every((f: any) => /permiss/i.test(f.message)), JSON.stringify(s.body.failed));
  // supervisor: aduaneiro sem documento não sai; os outros saem
  const r = await post('sup', '/roro/holds/bulk-release', { facilityId: F, holdIds: ids, notes: 'Frete pago' });
  assert.deepEqual([r.body.ok.length, r.body.failed.length], [2, 2]);
  assert.ok(r.body.failed.some((f: any) => f.vin === vin(1) && /documento|DI/i.test(f.message)));
  const c = await post('sup', '/roro/holds/bulk-release', { facilityId: F, holdIds: ids, docType: 'DI', docNumber: '26/0001234-5' });
  assert.equal(c.body.ok.length, 1);
  const v1 = (await call(`/roro/vehicles/${id[1]}`, { cookie: ck.sup })).body;
  assert.deepEqual(v1.holds, []);
  assert.deepEqual((await db.query(`SELECT customs_released, customs_doc_number FROM cargo_vehicles WHERE id = $1`, [id[1]])).rows[0], { customs_released: true, customs_doc_number: '26/0001234-5' });
  const rel = (await call(`/roro/holds?facilityId=${F}&status=released&q=26/0001234-5`, { cookie: ck.sup })).body.rows;
  assert.deepEqual(rel.map((h: any) => [h.type, h.docType, h.releasedBy]), [['customs', 'DI', 'Renata Prado (Ro-Ro)']]);
});

test('importação descarregada sem desembaraço recebe o bloqueio aduaneiro sozinha', { skip }, async () => {
  const op = await post('sup', '/roro/ramp/ops', { vesselVisitId: VISIT, operation: 'discharge', gangs: [{ code: 'A' }] });
  assert.equal(op.status, 201, JSON.stringify(op.body));
  const t = await post('clerk', `/roro/ramp/ops/${op.body.id}/tally`, { read: vin(4), gang: 'A' });
  assert.equal(t.body.outcome, 'ok', JSON.stringify(t.body));
  const p = (await call(`/roro/holds?facilityId=${F}&q=${vin(4).slice(-6)}`, { cookie: ck.sup })).body.rows;
  assert.deepEqual(p.map((h: any) => [h.type, h.source, h.appliedBy]), [['customs', 'system', null]]);
});
