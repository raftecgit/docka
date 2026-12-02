/**
 * Armazém › Layout 3D: o desenho vira estrutura real (endereços e docas), a versão protege contra
 * duas pessoas salvando ao mesmo tempo, endereço com carga não some do desenho e a ocupação vem
 * só do inventário real. Usa o layout de demonstração do ARM-W1 e devolve tudo como estava.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { call, login, STS01 } from './helpers';

const AREA = 'a0000000-0000-0000-0002-000000000001';
const skip = !process.env.DATABASE_ADMIN_URL && 'defina DATABASE_ADMIN_URL';
let db: Client;
let ana = '';
let original: any;

const doc = (l: any) => ({ version: l.version, width: l.width, depth: l.depth, height: l.height, elements: l.elements, flows: l.flows });
const put = (body: unknown) => call(`/warehouse/layout?areaId=${AREA}`, { method: 'PUT', cookie: ana, body });
const current = async () => (await call(`/warehouse/layout?areaId=${AREA}`, { cookie: ana })).body;

before(async () => {
  if (skip) return;
  db = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await db.connect();
  ana = await login('ana@docka.dev', { facilityId: STS01 });
  original = await current();
});

after(async () => {
  if (skip) return;
  // volta ao desenho original (sem os itens de teste)
  const now = await current();
  if (now.elements.length !== original.elements.length) await put({ ...doc(original), version: now.version });
  // a doca e os endereços de teste não ficam no terminal (a tela do armazém conta as docas)
  await db.query(`DELETE FROM facility_areas WHERE code = 'W-T9' AND area_type = 'dock'`);
  await db.query(`DELETE FROM storage_units WHERE area_id = $1 AND code LIKE 'R09-%' AND status = 'inactive'`, [AREA]);
  await db.end();
});

test('carrega o layout de demonstração com docas e áreas', { skip }, async () => {
  const areas = await call(`/warehouse/layout/areas?facilityId=${STS01}`, { cookie: ana });
  assert.equal(areas.status, 200);
  assert.ok(areas.body.some((a: any) => a.id === AREA && a.hasLayout));
  assert.equal(original.area.code, 'ARM-W1');
  assert.ok(original.canEdit);
  assert.ok(original.elements.some((e: any) => e.type === 'rack' && e.street === 1));
  assert.ok(original.docks.some((d: any) => d.code === 'W-D1'));
});

test('ocupação vem dos lotes reais, com posições e totais', { skip }, async () => {
  const o = await call(`/warehouse/layout/occupancy?areaId=${AREA}`, { cookie: ana });
  assert.equal(o.status, 200);
  assert.ok(o.body.totals.capacity > 1000);
  assert.ok(o.body.totals.pallets > 100);
  const p = o.body.positions.find((x: any) => x.lots.length);
  assert.ok(p.code && p.element);
  assert.ok(p.lots[0].lotNumber);
  assert.ok(o.body.byElement.length > 5);
});

test('salvar com versão antiga é recusado', { skip }, async () => {
  const r = await put({ ...doc(original), version: original.version - 1 });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'layout.errors.stale');
});

test('nova rua de porta-paletes e nova doca viram endereços e doca de verdade', { skip }, async () => {
  const now = await current();
  const rack = { id: 'test-r09', type: 'rack', x: 25, y: 48, rot: 0, street: 9, modules: 2, levels: 2, perLevel: 1, sides: 1 };
  const dock = { id: 'test-d9', type: 'dock', x: 40, y: 59.2, rot: 0, code: 'W-T9', short: 'T9', direction: 'out', dockKind: 'truck', label: 'Doca teste' };
  const r = await put({ ...doc(now), elements: [...now.elements, rack, dock] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.created, 4);
  assert.equal(r.body.layout.version, now.version + 1);
  const su = await db.query(`SELECT code, capacity, status FROM storage_units WHERE area_id = $1 AND code LIKE 'R09-%' ORDER BY code`, [AREA]);
  assert.deepEqual(su.rows.map((x) => x.code), ['R09-01-1-1', 'R09-01-2-1', 'R09-02-1-1', 'R09-02-2-1']);
  assert.ok(su.rows.every((x) => x.status === 'active' && Number(x.capacity) === 1));
  const d = await db.query(`SELECT area_type AS kind, attrs->>'direction' AS dir FROM facility_areas WHERE code = 'W-T9'`);
  assert.equal(d.rows[0]?.kind, 'dock');
  assert.equal(d.rows[0]?.dir, 'out');
});

test('endereço com carga não pode sair do desenho', { skip }, async () => {
  const now = await current();
  const r = await put({ ...doc(now), elements: now.elements.filter((e: any) => !(e.type === 'rack' && e.street === 1)) });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'layout.errors.occupiedRemoved');
  assert.match(r.body.message, /R01-/);
  assert.equal((await current()).version, now.version, 'nada foi gravado');
});

test('regras do desenho: rua repetida e item fora do prédio', { skip }, async () => {
  const now = await current();
  const dup = { id: 'test-dup', type: 'rack', x: 2, y: 2, rot: 0, street: 2, modules: 1, levels: 1, perLevel: 1, sides: 1 };
  const r = await put({ ...doc(now), elements: [...now.elements, dup] });
  assert.equal(r.status, 400);
  assert.ok(Object.values(r.body.fields).includes('layout.errors.duplicateStreet'));
  const far = { ...dup, street: 77, x: 500 };
  const r2 = await put({ ...doc(now), elements: [...now.elements, far] });
  assert.equal(r2.status, 400);
  assert.ok(Object.values(r2.body.fields).includes('layout.errors.outside'));
});

test('tirar a rua de teste desativa os endereços que o desenho criou', { skip }, async () => {
  const now = await current();
  const r = await put({ ...doc(now), elements: now.elements.filter((e: any) => !e.id.startsWith('test-')) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.removed, 4);
  const su = await db.query(`SELECT count(*)::int AS n FROM storage_units WHERE area_id = $1 AND code LIKE 'R09-%' AND status = 'active'`, [AREA]);
  assert.equal(su.rows[0].n, 0);
  const d = await db.query(`SELECT attrs ? 'layout' AS linked FROM facility_areas WHERE code = 'W-T9'`);
  assert.equal(d.rows[0]?.linked, false);
});

test('quem não opera o armazém não vê nem desenha', { skip }, async () => {
  const carlos = await login('carlos@docka.dev', { facilityId: STS01 });
  assert.equal((await call(`/warehouse/layout?areaId=${AREA}`, { cookie: carlos })).status, 403);
  const r = await call(`/warehouse/layout?areaId=${AREA}`, { method: 'PUT', cookie: carlos, body: doc(original) });
  assert.equal(r.status, 403);
});
