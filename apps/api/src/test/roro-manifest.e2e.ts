/**
 * Ro-Ro R1 — motor de manifestos:
 *  - manifesto por escala e direção; só quem tem roro.manifest importa e fecha;
 *  - simulação linha a linha (nada gravado), erros por campo, importação só das válidas;
 *  - layout A (CSV, português) e B (XLSX, inglês); reenvio corrige o que ainda não chegou;
 *  - PDF/imagem e .xls recusados com a orientação certa;
 *  - fechamento: short-shipped, recebimento tardio e cancelamento em lote;
 *  - planilha e relatório de viagem.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { manifestRows, vinCheckDigit, csvTable } from '@docka/shared';
import { API, call, login, T1 } from './helpers';
import { readXlsx, writeXlsx } from '../common/xlsx';

const skip = !process.env.DATABASE_ADMIN_URL && 'defina DATABASE_ADMIN_URL';
const F = 'f1111111-0000-0000-0000-000000000003';
const VISIT = '7e0e2e00-0000-0000-0000-00000000f601';
let db: Client;
const ck: Record<string, string> = {};
let manifestId = '';
const vin = (n: number) => {
  const raw = `9BWM2E000SP${800000 + n}`;
  return raw.slice(0, 8) + vinCheckDigit(raw) + raw.slice(9);
};
const bad = (v: string) => v.slice(0, 8) + (v[8] === '1' ? '2' : '1') + v.slice(9);

async function upload(path: string, name: string, data: Buffer | string, fields: Record<string, string>, who = 'sup') {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  form.append('file', new Blob([typeof data === 'string' ? Buffer.from(data, 'utf8') : data]), name);
  const r = await fetch(API + path, { method: 'POST', headers: { Cookie: ck[who], 'Accept-Language': 'pt-BR' }, body: form });
  return { status: r.status, body: await r.json() };
}
const csv = (rows: string[][]) => rows.map((r) => r.join(';')).join('\r\n');
const HEAD_A = ['VIN', 'SEM_VIN', 'MARCA', 'MODELO', 'TIPO', 'COMPRIMENTO', 'LARGURA', 'POL', 'POD', 'BL_BOOKING', 'EMBARCADOR_CNPJ', 'VAGA_PLANEJADA', 'KEY_TAG', 'COLUNA_EXTRA'];

async function purge() {
  await db.query(`SET app.allow_purge = 'on'`);
  const ids = `SELECT id FROM cargo_vehicles WHERE vin LIKE '9BWM2E%' OR vin LIKE 'E2EM-%'`;
  await db.query(`DELETE FROM vehicle_events WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM vehicle_holds WHERE vehicle_id IN (${ids})`);
  await db.query(`DELETE FROM cargo_vehicles WHERE vin LIKE '9BWM2E%' OR vin LIKE 'E2EM-%'`);
  await db.query(`RESET app.allow_purge`);
  await db.query(`DELETE FROM roro_manifests WHERE vessel_visit_id = $1`, [VISIT]);
  await db.query(`DELETE FROM vessel_visits WHERE id = $1`, [VISIT]);
}

before(async () => {
  if (skip) return;
  db = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await db.connect();
  await purge();
  await db.query(
    `INSERT INTO vessel_visits (id, tenant_id, facility_id, vessel_id, visit_ref, voyage_in, voyage_out, phase, eta, etd, shipping_line_id)
     VALUES ($1, $2, $3, 'fe000000-0000-0000-0000-000000000301', 'E2EMAN' || to_char(now(), 'SSMS'), '901N', '901S', 'created', now() + interval '4 days', now() + interval '5 days',
             (SELECT id FROM companies WHERE tenant_id = $2 AND cnpj = '34028316000103'))`,
    [VISIT, T1, F],
  );
  ck.sup = await login('roro@docka.dev');
  ck.clerk = await login('conferente@docka.dev');
});
after(async () => {
  if (skip) return;
  await purge();
  await db.end();
});

test('criar manifesto: escala do terminal, referência e permissão', { skip }, async () => {
  const no = await call('/roro/manifests', { method: 'POST', cookie: ck.clerk, body: { facilityId: F, vesselVisitId: VISIT, direction: 'export' } });
  assert.equal(no.status, 403);
  const wrong = await call('/roro/manifests', { method: 'POST', cookie: ck.sup, body: { facilityId: F, vesselVisitId: '7e000000-0000-0000-0000-000000000001', direction: 'export' } });
  assert.equal(wrong.body.fields.vesselVisitId, 'catalog.invalidRef');
  const r = await call('/roro/manifests', { method: 'POST', cookie: ck.sup, body: { facilityId: F, vesselVisitId: VISIT, direction: 'export', freeDays: '5' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.match(r.body.reference, /^E2EMAN\d+-E$/);
  assert.equal(r.body.line, 'Linha Azul', 'armador da escala por padrão');
  assert.equal(r.body.status, 'open');
  manifestId = r.body.id;
  const second = await call('/roro/manifests', { method: 'POST', cookie: ck.sup, body: { facilityId: F, vesselVisitId: VISIT, direction: 'export' } });
  assert.match(second.body.reference, /-E2$/);
  await db.query(`DELETE FROM roro_manifests WHERE id = $1`, [second.body.id]);
  const list = (await call(`/roro/manifests?facilityId=${F}`, { cookie: ck.clerk })).body;
  assert.ok(list.some((m: any) => m.id === manifestId) && list.some((m: any) => m.reference === 'AUES031S-E'));
});

test('simulação (layout A, CSV): erros por campo e nada gravado', { skip }, async () => {
  const seedVin = (await db.query(`SELECT vin FROM cargo_vehicles WHERE id = md5('ro-veh-exp-1')::uuid`)).rows[0].vin;
  const file = csv([
    HEAD_A,
    [vin(1), '', '', 'Polo', 'Carro', '4,07', '1,75', 'BRSSZ', 'BEZEE', 'BK-E2E-1', '62.001.110/0001-25', 'EXP-A1-03', 'KT-1', 'x'],
    [vin(2), '', '', 'Nivus', 'SUV', '4,27', '1,76', 'BRSSZ', 'DEBRV', 'BK-E2E-1', '', '', '', ''],
    ['ABC', '', '', '', 'Carro', '', '', '', '', '', '', '', '', ''],
    [bad(vin(3)), '', '', '', 'Carro', '', '', '', '', '', '', '', '', ''],
    [vin(4), '', '', '', 'Carro', '', '', 'BRSSZ', 'ZZZZZ', '', '', '', '', ''],
    [vin(5), '', '', '', 'Carro', '', '', '', '', '', '11.111.111/1111-11', '', '', ''],
    [vin(1), '', '', '', 'Carro', '', '', '', '', '', '', '', '', ''],
    [vin(6), '', '', '', 'Bicicleta', '', '', '', '', '', '', '', '', ''],
    [vin(7), '', '', '', 'Carro', '', '', '', '', '', '', 'NAO-EXISTE', '', ''],
    [seedVin, '', '', '', 'Carro', '', '', '', '', '', '', '', '', ''],
    ['', '', '', '', '', '', '', '', '', '', '', '', '', ''],
    ['E2EM-MAQ-1', 'S', '', 'Agrícola', 'Máquina', '6', '3', '', 'BEZEE', 'BK-E2E-2', '', 'EXP-A2-06', '', ''],
  ]);
  const fixed = file;
  const before = (await db.query(`SELECT count(*)::int n FROM cargo_vehicles WHERE manifest_id = $1`, [manifestId])).rows[0].n;
  const r = await upload(`/roro/manifests/${manifestId}/import`, 'manifesto.csv', fixed, { dryRun: '1' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const b = r.body;
  assert.equal(b.layout, 'A');
  assert.deepEqual(b.unknownColumns, ['COLUNA_EXTRA']);
  assert.equal(b.total, 11, 'linha em branco ignorada');
  const at = (line: number) => b.lines.find((l: any) => l.line === line);
  assert.equal(at(2).action, 'create');
  assert.equal(at(3).action, 'create', 'SUV vira carro');
  assert.deepEqual(at(4).errors.map((e: any) => e.code), ['roro.errors.vinFormat']);
  assert.deepEqual(at(5).errors.map((e: any) => e.code), ['roro.errors.vinCheckDigit']);
  assert.deepEqual(at(6).errors, [{ field: 'pod', code: 'roro.errors.portUnknown' }]);
  assert.deepEqual(at(7).errors, [{ field: 'shipperTaxId', code: 'roro.manifest.errors.companyUnknown' }]);
  assert.deepEqual(at(8).errors, [{ field: 'vin', code: 'roro.manifest.errors.duplicateInFile' }]);
  assert.deepEqual(at(9).errors, [{ field: 'unitType', code: 'roro.manifest.errors.unitType' }]);
  assert.deepEqual(at(10).errors, [{ field: 'plannedLane', code: 'roro.manifest.errors.laneUnknown' }]);
  assert.deepEqual(at(11).errors, [{ field: 'vin', code: 'roro.errors.vinExists' }], 'VIN de outro manifesto');
  assert.equal(at(13).action, 'create', 'máquina sem VIN');
  assert.deepEqual(at(13).warnings, [{ field: 'plannedLane', code: 'roro.manifest.warnings.laneBlocked' }]);
  assert.deepEqual([b.created, b.errors, b.applied], [3, 8, false]);
  assert.equal((await db.query(`SELECT count(*)::int n FROM cargo_vehicles WHERE manifest_id = $1`, [manifestId])).rows[0].n, before, 'nada gravado');
  // importar sem aceitar os erros não grava; com skipErrors grava só as boas
  const refused = await upload(`/roro/manifests/${manifestId}/import`, 'manifesto.csv', fixed, { dryRun: '0' });
  assert.equal(refused.body.applied, false);
  const ok = await upload(`/roro/manifests/${manifestId}/import`, 'manifesto.csv', fixed, { dryRun: '0', skipErrors: '1' });
  assert.equal(ok.body.applied, true);
  const rows = (await db.query(`SELECT vin, brand, unit_type, free_days, shipper_company_id IS NOT NULL AS shp, (SELECT code FROM storage_units WHERE id = planned_lane_id) AS lane, status FROM cargo_vehicles WHERE manifest_id = $1 ORDER BY vin`, [manifestId])).rows;
  assert.deepEqual(rows.map((x) => x.vin), [vin(1), vin(2), 'E2EM-MAQ-1']);
  const v1 = rows.find((x) => x.vin === vin(1));
  assert.deepEqual([v1.brand, v1.unit_type, v1.free_days, v1.shp, v1.lane, v1.status], ['Volkswagen', 'car', 5, true, 'EXP-A1-03', 'expected']);
  assert.equal(rows.find((x) => x.vin === 'E2EM-MAQ-1').unit_type, 'high_heavy');
  const ev = (await db.query(`SELECT source, data FROM vehicle_events e JOIN cargo_vehicles v ON v.id = e.vehicle_id WHERE v.vin = $1`, [vin(1)])).rows[0];
  assert.equal(ev.source, 'import');
  assert.match(ev.data.manifest, /-E$/);
  const m = (await call(`/roro/manifests/${manifestId}`, { cookie: ck.clerk })).body;
  assert.deepEqual([m.total, m.advised, m.imports.length], [3, 3, 3]);
  assert.equal(m.imports[0].created, 3);
});

test('reenvio em XLSX (layout B) corrige o que não chegou', { skip }, async () => {
  const xlsx = writeXlsx([
    {
      name: 'Manifest',
      rows: [
        ['VIN No', 'Make', 'Model', 'Unit Type', 'Length (m)', 'Width', 'POD', 'BL Number', 'Planned Slot', 'Shipper'],
        [vin(1), '', 'Polo Track', 'CAR', 4.07, 1.75, 'BEZEE', 'BK-E2E-1', 'EXP-A1-04', '62001110000125'],
        [vin(2), '', 'Nivus', 'CAR', 4.27, 1.76, 'DEBRV', 'BK-E2E-1', '', ''],
        [vin(8), 'VW', 'Virtus', 'car', 4.56, 1.75, 'DEBRV', 'BK-E2E-3', '', ''],
      ],
    },
  ]);
  assert.equal(readXlsx(xlsx)[1][0], vin(1), 'planilha gerada é lida de volta');
  const r = await upload(`/roro/manifests/${manifestId}/import`, 'manifest.xlsx', xlsx, { dryRun: '0' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.layout, 'B');
  assert.deepEqual([r.body.created, r.body.updated, r.body.unchanged, r.body.errors], [1, 1, 1, 0]);
  const l1 = r.body.lines.find((l: any) => l.vin === vin(1));
  assert.deepEqual(l1.changes, ['model']);
  const v1 = (await db.query(`SELECT model, (SELECT code FROM storage_units WHERE id = planned_lane_id) AS lane FROM cargo_vehicles WHERE vin = $1`, [vin(1)])).rows[0];
  assert.deepEqual([v1.model, v1.lane], ['Polo Track', 'EXP-A1-04']);
  // depois que chega, o manifesto não muda mais o modelo (a placa pode)
  const id1 = (await db.query(`SELECT id FROM cargo_vehicles WHERE vin = $1`, [vin(1)])).rows[0].id;
  const lane = (await db.query(`SELECT id FROM storage_units WHERE facility_id = $1 AND code = 'EXP-A2-05'`, [F])).rows[0].id;
  assert.equal((await call(`/roro/vehicles/${id1}/move`, { method: 'POST', cookie: ck.clerk, body: { laneId: lane } })).status, 201);
  const late = csv([['VIN', 'MODELO', 'TIPO', 'PLACA'], [vin(1), 'Outro', 'CARRO', '']]);
  const lr = await upload(`/roro/manifests/${manifestId}/import`, 'm.csv', late, { dryRun: '1' });
  assert.deepEqual(lr.body.lines[0].errors, [{ field: 'model', code: 'roro.manifest.errors.arrived' }]);
  const plate = csv([['VIN', 'MODELO', 'TIPO', 'COMPRIMENTO', 'LARGURA', 'POD', 'BL', 'PLACA'], [vin(1), 'Polo Track', 'CARRO', '4,07', '1,75', 'BEZEE', 'BK-E2E-1', 'ABC1D23']]);
  const pr = await upload(`/roro/manifests/${manifestId}/import`, 'm.csv', plate, { dryRun: '1' });
  assert.equal(pr.body.lines[0].action, 'update', JSON.stringify(pr.body.lines[0]));
  assert.deepEqual(pr.body.lines[0].changes.includes('plate'), true);
});

test('arquivos que não servem', { skip }, async () => {
  assert.equal((await upload(`/roro/manifests/${manifestId}/import`, 'manifesto.pdf', '%PDF-1.4', { dryRun: '1' })).body.fields.file, 'roro.manifest.errors.ocr');
  assert.equal((await upload(`/roro/manifests/${manifestId}/import`, 'manifesto.xls', 'xx', { dryRun: '1' })).body.fields.file, 'roro.manifest.errors.oldXls');
  assert.equal((await upload(`/roro/manifests/${manifestId}/import`, 'm.csv', 'MARCA;MODELO\r\nVW;Polo', { dryRun: '1' })).body.fields.file, 'roro.manifest.errors.noVinColumn');
  assert.equal((await upload(`/roro/manifests/${manifestId}/import`, 'm.xlsx', 'não é zip', { dryRun: '1' })).body.fields.file, 'roro.manifest.errors.badFile');
  assert.equal((await upload(`/roro/manifests/${manifestId}/import`, 'm.csv', 'VIN\r\nX', { dryRun: '1' }, 'clerk')).status, 403);
  // modelo baixável é lido pelo próprio motor
  const tpl = await fetch(`${API}/roro/manifests/template.csv`, { headers: { Cookie: ck.clerk } });
  const parsed = manifestRows(csvTable((await tpl.text()).replace(/^﻿/, '')));
  assert.ok(!('error' in parsed) && parsed.layout === 'A' && parsed.rows.length === 2);
});

test('fechamento: short-shipped, recebimento tardio e cancelamento em lote', { skip }, async () => {
  const c = await call(`/roro/manifests/${manifestId}/close`, { method: 'POST', cookie: ck.sup });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.equal(c.body.shortShipped, 3, 'os 3 que não chegaram');
  assert.deepEqual([c.body.manifest.status, c.body.manifest.shortShipped, c.body.manifest.arrived], ['closed', 3, 1]);
  assert.equal((await upload(`/roro/manifests/${manifestId}/import`, 'm.csv', 'VIN\r\nX', { dryRun: '1' })).status, 409);
  const short = (await call(`/roro/manifests/${manifestId}/short-shipped`, { cookie: ck.clerk })).body;
  assert.equal(short.length, 3);
  const v2 = short.find((x: any) => x.vin === vin(2));
  const lane = (await db.query(`SELECT id FROM storage_units WHERE facility_id = $1 AND code = 'EXP-A2-05'`, [F])).rows[0].id;
  const blocked = await call(`/roro/vehicles/${v2.id}/move`, { method: 'POST', cookie: ck.clerk, body: { laneId: lane } });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, 'roro.errors.shortShipped');
  assert.equal((await call(`/roro/manifests/${manifestId}/short-shipped`, { method: 'POST', cookie: ck.clerk, body: { vehicleIds: [v2.id], action: 'late' } })).status, 403);
  const late = await call(`/roro/manifests/${manifestId}/short-shipped`, { method: 'POST', cookie: ck.sup, body: { vehicleIds: [v2.id], action: 'late' } });
  assert.equal(late.body.done, 1);
  assert.equal((await call(`/roro/vehicles/${v2.id}/move`, { method: 'POST', cookie: ck.clerk, body: { laneId: lane } })).status, 201, 'tardio pode entrar');
  const rest = short.filter((x: any) => x.id !== v2.id).map((x: any) => x.id);
  const noReason = await call(`/roro/manifests/${manifestId}/short-shipped`, { method: 'POST', cookie: ck.sup, body: { vehicleIds: rest, action: 'cancel' } });
  assert.equal(noReason.body.fields.reason, 'validation.required');
  const cancel = await call(`/roro/manifests/${manifestId}/short-shipped`, { method: 'POST', cookie: ck.sup, body: { vehicleIds: rest, action: 'cancel', reason: 'Não embarcou na origem' } });
  assert.equal(cancel.body.done, 2);
  const again = await call(`/roro/manifests/${manifestId}/short-shipped`, { method: 'POST', cookie: ck.sup, body: { vehicleIds: rest, action: 'late' } });
  assert.equal(again.body.fields.vehicleIds, 'roro.manifest.errors.notShort');
  const m = (await call(`/roro/manifests/${manifestId}`, { cookie: ck.clerk })).body;
  assert.deepEqual([m.shortShipped, m.cancelled, m.arrived], [0, 2, 2]);
  const ev = (await db.query(`SELECT array_agg(event_type ORDER BY id) t FROM vehicle_events WHERE vehicle_id = $1`, [v2.id])).rows[0].t;
  assert.deepEqual(ev.slice(-4), ['short_shipped', 'late_receipt', 'received', 'parked']);
  const re = await call(`/roro/manifests/${manifestId}/reopen`, { method: 'POST', cookie: ck.sup });
  assert.equal(re.body.status, 'open');
});

test('planilha e relatório de viagem', { skip }, async () => {
  const x = await fetch(`${API}/roro/manifests/${manifestId}/export.xlsx`, { headers: { Cookie: ck.clerk, 'Accept-Language': 'pt-BR' } });
  assert.equal(x.status, 200);
  assert.match(x.headers.get('content-disposition') ?? '', /manifesto-E2EMAN\d+-E\.xlsx/);
  const rows = readXlsx(Buffer.from(await x.arrayBuffer()));
  assert.equal(rows[0][0], 'VIN');
  assert.equal(rows.length, 1 + 4);
  assert.ok(rows.some((r) => r[0] === vin(1) && r.includes('EXP-A2-05')));
  const p = await fetch(`${API}/roro/manifests/${manifestId}/report.pdf`, { headers: { Cookie: ck.clerk, 'Accept-Language': 'pt-BR' } });
  assert.equal(p.headers.get('content-type'), 'application/pdf');
  const pdf = Buffer.from(await p.arrayBuffer()).toString('latin1');
  assert.ok(pdf.startsWith('%PDF-1.4') && pdf.includes('Relat\xf3rio de viagem') && pdf.includes(vin(1)));
  const big = await fetch(`${API}/roro/manifests/${(await db.query(`SELECT id FROM roro_manifests WHERE reference = 'AUES031S-E'`)).rows[0].id}/report.pdf`, { headers: { Cookie: ck.clerk } });
  const txt = Buffer.from(await big.arrayBuffer()).toString('latin1');
  assert.match(txt, /\/Count [2-9]/, 'relatório longo tem mais de uma página');
});
