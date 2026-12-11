/**
 * Ro-Ro R8 — apuração de quantidades e Track VIN:
 *  - lote = fluxo + BL/booking + escala + sacado; handling de descarga, vehicle-days excedentes (dias corridos com entrada e saída) e serviços;
 *  - o fechamento grava as quantidades; o mesmo evento não entra de novo; veículo no pátio entra de novo só com os dias novos;
 *  - cancelamento devolve as quantidades; faturado não muda; documentos PDF/XLS;
 *  - API do billing com chave (Bearer): lista, lê e confirma (idempotente); chave revogada não entra.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { vinCheckDigit } from '@docka/shared';
import { API, call, login, T1 } from './helpers';

const skip = !process.env.DATABASE_ADMIN_URL && 'defina DATABASE_ADMIN_URL';
const F = 'f1111111-0000-0000-0000-000000000003';
const BL = `E2E-BL-${Date.now().toString(36).toUpperCase()}`;
let db: Client;
const ck: Record<string, string> = {};
const id: Record<number, string> = {};
const vin = (n: number) => {
  const raw = `LGXB8E000SP${800000 + n}`;
  return raw.slice(0, 8) + vinCheckDigit(raw) + raw.slice(9);
};
const post = (who: string, path: string, body: unknown = {}) => call(path, { method: 'POST', cookie: ck[who], body });
const get = (who: string, path: string) => call(path, { cookie: ck[who] });
const token = `dk_${randomBytes(24).toString('base64url')}`;
const bearer = (path: string, init: { method?: string; body?: unknown; tk?: string } = {}) =>
  fetch(`${API}${path}`, {
    method: init.method ?? 'GET',
    headers: { Authorization: `Bearer ${init.tk ?? token}`, 'Content-Type': 'application/json' },
    body: init.body ? JSON.stringify(init.body) : undefined,
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
let today = '';
let yesterday = '';
let key = '';

async function purge() {
  const ids = `SELECT id FROM cargo_vehicles WHERE vin LIKE 'LGXB8E%'`;
  await db.query(`DELETE FROM roro_charge_closures WHERE id IN (SELECT closure_id FROM roro_charge_items WHERE vehicle_id IN (${ids}))`);
  await db.query(`DELETE FROM roro_service_orders WHERE vehicle_id IN (${ids})`);
  await db.query(`SET app.allow_purge = 'on'`);
  await db.query(`DELETE FROM vehicle_events WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM vehicle_holds WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM cargo_vehicles WHERE vin LIKE 'LGXB8E%'`);
  await db.query(`RESET app.allow_purge`);
  await db.query(`DELETE FROM integration_tokens WHERE name LIKE 'e2e%'`);
}

before(async () => {
  if (skip) return;
  db = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await db.connect();
  await purge();
  ck.sup = await login('roro@docka.dev');
  ck.clerk = await login('conferente@docka.dev');
  const d = (await db.query(`SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date::text t, ((now() AT TIME ZONE 'America/Sao_Paulo')::date - 1)::text y`)).rows[0];
  today = d.t;
  yesterday = d.y;
  const base = (await db.query(`SELECT vessel_visit_id, consignee_company_id FROM cargo_vehicles WHERE id = md5('ro-veh-imp-1')::uuid`)).rows[0];
  for (const n of [1, 2, 3]) {
    const r = await post('sup', '/roro/vehicles', { facilityId: F, vin: vin(n), unitType: 'car', flow: 'import', make: 'BYD', model: 'Dolphin', pod: 'BRSSZ', lengthM: 4.3 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    id[n] = r.body.id;
  }
  // chegaram há 12 dias (5 free days); o 1 saiu há 2 dias
  await db.query(
    `UPDATE cargo_vehicles SET bl_booking = $1, vessel_visit_id = $2, consignee_company_id = $3, free_days = 5, status = 'in_yard', customs_released = true,
            arrived_at = now() - interval '12 days' WHERE vin LIKE 'LGXB8E%'`,
    [BL, base.vessel_visit_id, base.consignee_company_id],
  );
  await db.query(`UPDATE cargo_vehicles SET status = 'delivered', departed_at = now() - interval '2 days' WHERE id = $1`, [id[1]]);
  for (const n of [1, 2, 3]) {
    await db.query(`INSERT INTO vehicle_events (tenant_id, facility_id, vehicle_id, event_type, occurred_at, source, data) VALUES ($1, $2, $3, 'discharged', now() - interval '12 days', 'system', '{}')`, [T1, F, id[n]]);
  }
  key = ['import', BL, base.vessel_visit_id, base.consignee_company_id].join('|');
  await db.query(`INSERT INTO integration_tokens (tenant_id, name, token_hash, scopes) VALUES ($1, 'e2e billing', $2, '{roro.billing}')`, [T1, createHash('sha256').update(token).digest('hex')]);
});
after(async () => {
  if (skip) return;
  await purge();
  await db.end();
});

test('apuração do lote: handling, vehicle-days e serviços; fechamento sem repetir', { skip }, async () => {
  // um serviço executado no 2
  const o = (await post('sup', '/roro/services', { facilityId: F, vehicleId: id[2], kind: 'epc', services: ['preservation'] })).body;
  await post('sup', `/roro/services/${o.id}/start`);
  await post('sup', `/roro/services/${o.id}/finish`);

  assert.equal((await get('clerk', `/roro/billing/lots?facilityId=${F}`)).status, 403, 'conferente não apura');
  const lots = (await get('sup', `/roro/billing/lots?facilityId=${F}&q=${BL}`)).body;
  assert.equal(lots.asOf, today);
  assert.equal(lots.lots.length, 1);
  const l = lots.lots[0];
  assert.equal(l.key, key);
  assert.ok(l.payer);
  // 1: 11 dias (12 atrás → 2 atrás) = 6 excedentes; 2 e 3: 13 dias = 8 cada
  assert.deepEqual([l.pending.units, l.pending.handlingDischarge, l.pending.excessDays, l.pending.vehicleDays, l.pending.services.preservation], [3, 3, 22, 37, 1]);
  assert.deepEqual([l.vehicles, l.inYard, l.freeDays], [3, 2, 5]);

  assert.equal((await get('sup', `/roro/billing/lot?facilityId=${F}&key=${encodeURIComponent(key)}&asOf=2999-01-01`)).body.fields?.asOf, 'roro.billing.errors.future');
  const detail = (await get('sup', `/roro/billing/lot?facilityId=${F}&key=${encodeURIComponent(key)}&asOf=${yesterday}`)).body;
  const r2 = detail.rows.find((r: any) => r.vin === vin(2));
  assert.deepEqual([r2.days, r2.excess], [12, 7]);

  // fecha até ontem
  const c1 = await post('sup', '/roro/billing/closures', { facilityId: F, key, asOf: yesterday });
  assert.equal(c1.status, 201, JSON.stringify(c1.body));
  assert.match(c1.body.number, /^AP\d{2}-\d{6}$/);
  assert.deepEqual([c1.body.units, c1.body.summary.handlingDischarge, c1.body.summary.excessDays, c1.body.summary.services.preservation], [3, 3, 20, undefined], 'o serviço de hoje fica para depois');
  const st = c1.body.lines.find((x: any) => x.vin === vin(2) && x.kind === 'storage');
  assert.equal(st.qty, 7);
  assert.equal(st.from, new Date(Date.parse(`${yesterday}T12:00:00Z`) - 6 * 86400000).toISOString().slice(0, 10), 'excedente começa depois dos 5 free days');
  if (c1.body.fileWrittenAt) {
    const f = join(process.env.STORAGE_DIR ?? '/tmp/docka-storage', 'edi-troca', T1, 'billing', 'saida', `${c1.body.number}.json`);
    if (existsSync(f)) assert.equal(JSON.parse(readFileSync(f, 'utf8')).totals.excessDays, 20);
  }

  // hoje: só o dia novo dos dois que ficaram e o serviço de hoje
  const again = (await get('sup', `/roro/billing/lot?facilityId=${F}&key=${encodeURIComponent(key)}`)).body;
  assert.deepEqual([again.pending.units, again.pending.handlingDischarge, again.pending.excessDays, again.pending.services.preservation], [2, 0, 2, 1]);
  assert.equal(again.rows.find((r: any) => r.vin === vin(2)).billedExcess, 7);
  const c2 = (await post('sup', '/roro/billing/closures', { facilityId: F, key })).body;
  assert.equal(c2.summary.excessDays, 2);
  assert.equal((await post('sup', '/roro/billing/closures', { facilityId: F, key })).body.code, 'roro.billing.errors.nothing');

  // cancelar devolve; o track mostra o fechamento
  const can = (await post('sup', `/roro/billing/closures/${c2.id}/cancel`, { reason: 'Data errada' })).body;
  assert.equal(can.status, 'cancelled');
  assert.equal((await get('sup', `/roro/billing/lot?facilityId=${F}&key=${encodeURIComponent(key)}`)).body.pending.excessDays, 2);
  const tr = (await get('clerk', `/roro/billing/track?facilityId=${F}&q=${vin(2).slice(-6)}`)).body;
  assert.equal(tr.length, 1);
  assert.deepEqual(tr[0].closures, [c1.body.number]);
  assert.equal(tr[0].services[0].kind, 'epc');
  assert.equal((await get('clerk', `/roro/billing/track?facilityId=${F}&q=${BL}`)).body.length, 3, 'busca pelo BL, inclusive o que já saiu');

  // documentos
  for (const type of ['summary', 'chassis', 'extra']) {
    const pdf = await fetch(`${API}/roro/billing/closures/${c1.body.id}/doc?type=${type}&format=pdf`, { headers: { Cookie: ck.sup } });
    assert.equal(pdf.status, 200);
    assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
    const x = await fetch(`${API}/roro/billing/closures/${c1.body.id}/doc?type=${type}&format=xlsx`, { headers: { Cookie: ck.sup } });
    assert.equal(x.status, 200);
    assert.equal(Buffer.from(await x.arrayBuffer()).subarray(0, 2).toString(), 'PK');
  }
});

test('API do billing: chave, leitura e confirmação', { skip }, async () => {
  assert.equal((await bearer('/billing-api/roro/closures', { tk: 'dk_invalida_invalida_invalida' })).status, 401);
  assert.equal((await fetch(`${API}/billing-api/roro/closures`)).status, 401);
  const list = await bearer('/billing-api/roro/closures');
  assert.equal(list.status, 200, JSON.stringify(list.body));
  const mine = list.body.find((c: any) => c.blBooking === BL);
  assert.ok(mine, 'o fechamento aberto aparece');
  assert.equal(list.body.filter((c: any) => c.blBooking === BL).length, 1, 'cancelado não aparece como pronto');
  assert.ok(mine.items.every((i: any) => !('amount' in i)), 'só quantidades');
  assert.equal(mine.items.filter((i: any) => i.kind === 'handling_discharge').length, 3);
  const ack = await bearer(`/billing-api/roro/closures/${mine.id}/ack`, { method: 'POST', body: { billingRef: 'NF-2026-0042' } });
  assert.equal(ack.status, 201, JSON.stringify(ack.body));
  assert.equal(ack.body.status, 'billed');
  assert.equal((await bearer(`/billing-api/roro/closures/${mine.id}/ack`, { method: 'POST', body: { billingRef: 'NF-2026-0042' } })).status, 201, 'mesma confirmação de novo');
  assert.equal((await bearer(`/billing-api/roro/closures/${mine.id}/ack`, { method: 'POST', body: { billingRef: 'NF-OUTRA' } })).body.code, 'roro.billing.errors.billed');
  const ui = (await get('sup', `/roro/billing/closures/${mine.id}`)).body;
  assert.deepEqual([ui.status, ui.billingRef, ui.billedVia], ['billed', 'NF-2026-0042', 'api']);
  assert.equal((await post('sup', `/roro/billing/closures/${mine.id}/cancel`, { reason: 'Tentativa' })).body.code, 'roro.billing.errors.billed');
  assert.ok(!(await bearer('/billing-api/roro/closures')).body.some((c: any) => c.id === mine.id), 'faturado sai da fila');
  assert.equal((await db.query(`SELECT last_used_at IS NOT NULL u FROM integration_tokens WHERE name = 'e2e billing'`)).rows[0].u, true);
  await db.query(`UPDATE integration_tokens SET revoked_at = now() WHERE name = 'e2e billing'`);
  assert.equal((await bearer('/billing-api/roro/closures')).status, 401);
});
