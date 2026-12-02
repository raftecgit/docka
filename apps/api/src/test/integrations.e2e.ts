/** Integrações e EDI: COPARN → bookings, de-para e reprocessamento, APERAK, CODECO, leitura da pasta, conectores e mensagens. */
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "pg";
import { call, login, upload, STS01 } from "./helpers";

const LAZ_CONN = "c1000000-0000-0000-0000-000000000001";
const ATS_CONN = "c1000000-0000-0000-0000-000000000002";
const LAZ_PARTNER = "c2000000-0000-0000-0000-000000000001";
const MAES = "7e000000-0000-0000-0000-000000000002";
const run = Date.now().toString(36).toUpperCase().slice(-6);
const letters = () =>
  Array.from({ length: 3 }, () =>
    String.fromCharCode(65 + Math.floor(Math.random() * 26)),
  ).join("");
const BAD_POD = `QZ${letters()}`;
const bkA = `TA${run}`;
const bkB = `TB${run}`;
const bkC = `TC${run}`;
let ana = "";
let fileId = "";
let exchangeDir = "";

const coparn = (sender: string, ref: string, msgs: string[][]) =>
  [
    `UNB+UNOA:2+${sender}+STS01+261201:1000+${ref}`,
    ...msgs.flat(),
    `UNZ+${msgs.length}+${ref}`,
  ]
    .map((s) => s + "'")
    .join("\n") + "\n";
const msg = (n: number, body: string[]) => [
  `UNH+${n}+COPARN:D:00B:UN:SMDG20`,
  ...body,
  `UNT+${body.length + 2}+${n}`,
];
const booking = (
  nbr: string,
  fn: string,
  imo: string,
  pod: string,
  iso = "45G1",
  qty = 4,
) => [
  `BGM+126+${nbr}+${fn}`,
  `RFF+BN:${nbr}`,
  `TDT+20+612S+1++LAZ:172:20+++${imo}:146::MAERSK SANTANA`,
  "NAD+CZ+++EXPORTADORA TESTE",
  `EQD+CN++${iso}:102:5+2`,
  `EQN+${qty}`,
  `LOC+11+${pod}:139:6`,
];
const bytes = (s: string) => new TextEncoder().encode(s);

before(async () => {
  ana = await login("ana@docka.dev", { facilityId: STS01 });
});

test("visão geral: indicadores, conectores do seed e pasta de troca", async () => {
  const r = await call(`/integrations?facilityId=${STS01}`, { cookie: ana });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const ids = r.body.connectors.map((c: any) => c.id);
  assert.ok(ids.includes(LAZ_CONN) && ids.includes(ATS_CONN));
  const laz = r.body.connectors.find((c: any) => c.id === LAZ_CONN);
  assert.equal(laz.edi.unbSenderId, "LINHAAZUL");
  assert.equal(laz.edi.inboundPath, "linha-azul/entrada");
  assert.equal(typeof r.body.kpis.messagesToday, "number");
  assert.ok(Array.isArray(r.body.queues));
  exchangeDir = r.body.exchangeDir;
  assert.ok(exchangeDir.includes("11111111-1111-1111-1111-111111111111"));
});

test("COPARN enviado: cria, recusa com erro e cancela; repetido não duplica", async () => {
  const content = coparn("LINHAAZUL", `T${run}`, [
    msg(1, booking(bkA, "9", "9476202", "NLRTM")),
    msg(2, booking(bkB, "9", "9476202", BAD_POD, "22G1", 2)),
    msg(3, booking(bkC, "9", "9999999", "DEHAM")),
    msg(4, [`BGM+126+${bkA}+1`, `RFF+BN:${bkA}`]),
  ]);
  const r = await upload(
    "/integrations/edi-files",
    ana,
    { partnerId: LAZ_PARTNER },
    {
      name: `COPARN_TESTE_${run}.edi`,
      type: "text/plain",
      bytes: bytes(content),
    },
  );
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.duplicate, false);
  fileId = r.body.fileId;

  const d = (await call(`/integrations/edi-files/${fileId}`, { cookie: ana }))
    .body;
  assert.equal(d.status, "partial");
  assert.equal(d.messageType, "COPARN");
  assert.deepEqual(
    [d.created, d.updated, d.cancelled, d.errors],
    [1, 0, 1, 2],
    JSON.stringify(d.messages),
  );
  assert.equal(d.sender, "LINHAAZUL");
  assert.ok(d.lines[0].startsWith("UNB+UNOA:2+LINHAAZUL"));
  const codes = d.problems.map((e: any) => e.code).sort();
  assert.deepEqual(codes, [
    "edi.errors.unknownLocode",
    "edi.errors.vesselNotFound",
  ]);
  const loc = d.problems.find(
    (e: any) => e.code === "edi.errors.unknownLocode",
  );
  assert.equal(loc.mapping.externalCode, BAD_POD);
  assert.ok(
    d.lines[loc.lineNo - 1].includes(BAD_POD),
    "linha do erro aponta o segmento",
  );
  assert.equal(d.canAperak, true);

  // o booking A foi criado pelo EDI e depois cancelado
  const v = (await call(`/vessel-export/${MAES}`, { cookie: ana })).body;
  const a = v.bookings.find((b: any) => b.bookingNumber === bkA);
  assert.equal(a.source, "edi");
  assert.equal(a.state, "cancelled");
  assert.ok(a.lastEdiAt);
  assert.ok(!v.bookings.some((b: any) => b.bookingNumber === bkB));

  const again = await upload(
    "/integrations/edi-files",
    ana,
    { partnerId: LAZ_PARTNER },
    { name: "repetido.edi", type: "text/plain", bytes: bytes(content) },
  );
  assert.equal(again.body.duplicate, true);
  assert.equal(again.body.fileId, fileId);
});

test("de-para do porto reprocessa o arquivo; APERAK informa o que sobrou", async () => {
  const d = (await call(`/integrations/edi-files/${fileId}`, { cookie: ana }))
    .body;
  const loc = d.problems.find(
    (e: any) => e.code === "edi.errors.unknownLocode",
  );
  const bad = await call("/integrations/edi-mappings", {
    method: "POST",
    cookie: ana,
    body: { errorId: loc.id, internalValue: "ZZZZZ" },
  });
  assert.equal(bad.status, 400);
  assert.equal(
    bad.body.fields.internalValue,
    "integrations.errors.unknownPort",
  );
  const ok = await call("/integrations/edi-mappings", {
    method: "POST",
    cookie: ana,
    body: { errorId: loc.id, internalValue: "BEANR" },
  });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));

  const d2 = (await call(`/integrations/edi-files/${fileId}`, { cookie: ana }))
    .body;
  assert.equal(d2.errors, 1, "sobrou só o navio não encontrado");
  assert.equal(d2.reprocessCount, 1);
  assert.equal(d2.runs[0].trigger, "mapping_change");
  assert.ok(
    d2.problems.some(
      (e: any) =>
        e.code === "edi.errors.unknownLocode" && e.status === "resolved",
    ),
  );
  const v = (await call(`/vessel-export/${MAES}`, { cookie: ana })).body;
  const b = v.bookings.find((x: any) => x.bookingNumber === bkB);
  assert.ok(b, "booking B criado depois do de-para");
  assert.deepEqual(b.pods, ["BEANR"]);

  // reprocessar de novo não duplica: B vira alteração
  const re = await call(`/integrations/edi-files/${fileId}/reprocess`, {
    method: "POST",
    cookie: ana,
  });
  assert.equal(re.status, 201);
  const d3 = (await call(`/integrations/edi-files/${fileId}`, { cookie: ana }))
    .body;
  assert.equal(
    d3.messages.find((m: any) => m.businessKey === bkB).action,
    "update",
  );

  const ap = await call(`/integrations/edi-files/${fileId}/aperak`, {
    method: "POST",
    cookie: ana,
  });
  assert.equal(ap.status, 201, JSON.stringify(ap.body));
  const a = (
    await call(`/integrations/edi-files/${ap.body.fileId}`, { cookie: ana })
  ).body;
  assert.equal(a.messageType, "APERAK");
  assert.equal(a.direction, "out");
  assert.equal(a.status, "sent", "gravado na pasta de saída");
  assert.ok(a.lines.some((l: string) => l.startsWith("ERC+vesselNotFound")));
  assert.ok(
    a.lines.some((l: string) => l.includes("Vessel call not found")),
    "texto em inglês para o armador",
  );
  assert.ok(existsSync(join(exchangeDir, "linha-azul", "saida", a.fileName)));
  const files = (
    await call("/integrations/edi-files?tab=APERAK", { cookie: ana })
  ).body;
  assert.ok(files.rows.some((f: any) => f.id === ap.body.fileId));
  const orig = (
    await call(`/integrations/edi-files/${fileId}`, { cookie: ana })
  ).body;
  assert.equal(orig.acks[0].type, "APERAK");
});

test("arquivo quebrado é rejeitado; arquivo que não é EDI é recusado", async () => {
  const broken = `UNB+UNOA:2+LINHAAZUL+STS01+261201:1000+X${run}\nUNH+1+COPARN:D:00B:UN:SMDG20'\nBGM+126+X${run}+9'\nUNT+3+1'\nUNZ+1+X${run}'\n`;
  const r = await upload(
    "/integrations/edi-files",
    ana,
    { partnerId: LAZ_PARTNER },
    { name: `quebrado_${run}.edi`, type: "text/plain", bytes: bytes(broken) },
  );
  const d = (
    await call(`/integrations/edi-files/${r.body.fileId}`, { cookie: ana })
  ).body;
  assert.equal(d.status, "rejected");
  assert.equal(d.problems[0].code, "edi.errors.unterminated");
  assert.equal(d.problems[0].lineNo, 1);

  const pdf = await upload(
    "/integrations/edi-files",
    ana,
    { partnerId: LAZ_PARTNER },
    { name: "x.pdf", type: "application/pdf", bytes: bytes("%PDF-1.4") },
  );
  assert.equal(pdf.status, 415);
  assert.equal(pdf.body.code, "integrations.errors.notEdifact");
  const wrong = await upload(
    "/integrations/edi-files",
    ana,
    { partnerId: "00000000-0000-0000-0000-000000000000" },
    { name: "a.edi", type: "text/plain", bytes: bytes(broken + " ") },
  );
  assert.equal(wrong.status, 404);
  const other = coparn("OUTRO", `O${run}`, [
    msg(1, booking(`TO${run}`, "9", "9476202", "NLRTM")),
  ]);
  const ws = await upload(
    "/integrations/edi-files",
    ana,
    { partnerId: LAZ_PARTNER },
    { name: "outro.edi", type: "text/plain", bytes: bytes(other) },
  );
  const wd = (
    await call(`/integrations/edi-files/${ws.body.fileId}`, { cookie: ana })
  ).body;
  assert.equal(wd.problems[0].code, "edi.errors.wrongSender");
});

test("leitura da pasta de entrada do parceiro", async () => {
  const dir = join(exchangeDir, "atlantico-sul", "entrada");
  await mkdir(dir, { recursive: true });
  const name = `COPARN_ATS_${run}.edi`;
  const bk = `TS${run}`;
  await writeFile(
    join(dir, name),
    coparn("ATLSUL", `S${run}`, [
      msg(1, [
        `BGM+126+${bk}+9`,
        `RFF+BN:${bk}`,
        "TDT+20+612S+1++ATS:172:20+++9476202:146::MAERSK SANTANA",
        "EQD+CN++22G1:102:5+2",
        "EQN+3",
        "LOC+11+ESVLC:139:6",
      ]),
    ]),
  );
  const r = await call("/integrations/poll", {
    method: "POST",
    cookie: ana,
    body: { connectorId: ATS_CONN },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.errors, []);
  // a leitura automática pode ter pego antes: o que importa é o arquivo ter sido lido e movido
  const files = (
    await call(`/integrations/edi-files?q=${name}`, { cookie: ana })
  ).body;
  assert.equal(files.rows.length, 1);
  assert.equal(files.rows[0].status, "processed");
  assert.equal(files.rows[0].channelPath, "atlantico-sul/entrada");
  assert.ok(existsSync(join(dir, "processados", name)));
  assert.ok(!existsSync(join(dir, name)));
});

test("conectores: validação, criação, teste, pausa e edição", async () => {
  const bad = await call("/integrations/connectors", {
    method: "POST",
    cookie: ana,
    body: {
      name: "x",
      systemType: "EDI",
      protocol: "rest",
      edi: {
        companyId: "",
        unbSenderId: "A/B",
        unbReceiverId: "STS01",
        inboundPath: "../etc",
      },
    },
  });
  assert.equal(bad.status, 400);
  for (const f of [
    "name",
    "edi.companyId",
    "edi.inboundPath",
    "edi.unbSenderId",
  ])
    assert.ok(bad.body.fields[f], `${f}: ${JSON.stringify(bad.body.fields)}`);

  const lines = (
    await call("/catalog-options/companies?type=shipping_line", { cookie: ana })
  ).body;
  const sender = `T${run}`;
  const body = {
    facilityId: STS01,
    name: `Teste EDI ${run}`,
    systemType: "EDI",
    protocol: "sftp_edi",
    edi: {
      companyId: lines[0].id,
      unbSenderId: sender,
      unbReceiverId: "STS01",
      inboundPath: `teste-${run.toLowerCase()}/entrada`,
      outboundPath: `teste-${run.toLowerCase()}/saida`,
      locode: "BRSSZ",
      sendCodeco: true,
    },
  };
  const c = await call("/integrations/connectors", {
    method: "POST",
    cookie: ana,
    body,
  });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.equal(c.body.state, "unknown");
  assert.equal(c.body.edi.unbSenderId, sender);
  assert.ok(
    existsSync(join(exchangeDir, `teste-${run.toLowerCase()}`, "entrada")),
    "pastas criadas",
  );

  const t = await call(`/integrations/connectors/${c.body.id}/test`, {
    method: "POST",
    cookie: ana,
  });
  assert.equal(t.body.ok, true, JSON.stringify(t.body));
  assert.equal(t.body.detail, "integrations.test.folderOk");

  const dup = await call("/integrations/connectors", {
    method: "POST",
    cookie: ana,
    body: { ...body, name: `Outro ${run}` },
  });
  assert.equal(dup.status, 409);

  const p = await call(`/integrations/connectors/${c.body.id}/pause`, {
    method: "POST",
    cookie: ana,
  });
  assert.equal(p.body.state, "paused");
  const r = await call(`/integrations/connectors/${c.body.id}/resume`, {
    method: "POST",
    cookie: ana,
  });
  assert.notEqual(r.body.state, "paused");
  const e = await call(`/integrations/connectors/${c.body.id}`, {
    method: "PATCH",
    cookie: ana,
    body: { ...body, name: `Teste EDI ${run} (editado)`, active: false },
  });
  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.equal(e.body.state, "inactive");

  const h = await call("/integrations/connectors", {
    method: "POST",
    cookie: ana,
    body: {
      name: `TOS teste ${run}`,
      systemType: "TOS",
      protocol: "amqp",
      vendor: "Navis N4",
      credentialsRef: "TOS_AMQP",
    },
  });
  assert.equal(h.status, 201, JSON.stringify(h.body));
  const ht = await call(`/integrations/connectors/${h.body.id}/test`, {
    method: "POST",
    cookie: ana,
  });
  assert.equal(ht.body.detail, "integrations.test.notSupported");
  const noUrl = await call("/integrations/connectors", {
    method: "POST",
    cookie: ana,
    body: { name: "WMS", systemType: "WMS", protocol: "rest" },
  });
  assert.equal(noUrl.body.fields.baseUrl, "validation.required");
});

test("CODECO das passagens no gate", async () => {
  const r = await call("/integrations/codeco", {
    method: "POST",
    cookie: ana,
    body: { connectorId: LAZ_CONN },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  if (r.body.fileId) {
    const d = (
      await call(`/integrations/edi-files/${r.body.fileId}`, { cookie: ana })
    ).body;
    assert.equal(d.messageType, "CODECO");
    assert.equal(d.total, r.body.messages);
    assert.ok(d.lines[0].startsWith("UNB+UNOA:2+STS01+LINHAAZUL"));
    assert.ok(d.lines.some((l: string) => l.startsWith("LOC+165+BRSSZ")));
  }
  // logo em seguida não há nada novo
  const again = await call("/integrations/codeco", {
    method: "POST",
    cookie: ana,
    body: { connectorId: LAZ_CONN },
  });
  assert.equal(again.body.messages, 0);
});

test("mensagens com sistemas: recolocar na fila e descartar", async (t) => {
  if (!process.env.DATABASE_ADMIN_URL)
    return t.skip(
      "precisa de DATABASE_ADMIN_URL para criar a mensagem de teste",
    );
  const db = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await db.connect();
  let id = "";
  try {
    const conn = (
      await db.query(
        `SELECT id FROM integration_connectors WHERE system_type = 'TOS' AND name LIKE 'TOS teste%' ORDER BY updated_at DESC LIMIT 1`,
      )
    ).rows[0]?.id;
    assert.ok(conn, "conector TOS de teste criado no teste anterior");
    id = (
      await db.query(
        `INSERT INTO integration_messages (tenant_id, connector_id, direction, message_type, correlation_id, idempotency_key, queue_name, payload, status, attempts, last_error)
       VALUES ('11111111-1111-1111-1111-111111111111', $1, 'outbound', 'truckvisit.create', 'AG-TESTE', $2, 'tos.out.gate', '{"plate":"ABC1D23"}', 'dead_letter', 5, 'N4 respondeu 500') RETURNING id`,
        [conn, `k-${run}`],
      )
    ).rows[0].id;
  } finally {
    await db.end();
  }
  const page = (
    await call("/integrations/messages?tab=dead_letter&system=TOS", {
      cookie: ana,
    })
  ).body;
  assert.ok(page.rows.some((m: any) => m.id === id));
  assert.ok(page.counts.dead_letter >= 1);
  const d = (await call(`/integrations/messages/${id}`, { cookie: ana })).body;
  assert.deepEqual(d.payload, { plate: "ABC1D23" });
  const r = await call(`/integrations/messages/${id}/retry`, {
    method: "POST",
    cookie: ana,
    body: {},
  });
  assert.equal(r.body.status, "pending");
  assert.equal(r.body.actions[0].action, "move_from_dlq");
  assert.equal(
    (
      await call(`/integrations/messages/${id}/retry`, {
        method: "POST",
        cookie: ana,
        body: {},
      })
    ).status,
    409,
  );
  const x = await call(`/integrations/messages/${id}/discard`, {
    method: "POST",
    cookie: ana,
    body: { note: "teste" },
  });
  assert.equal(x.body.status, "discarded");
  assert.equal(x.body.actions.length, 2);
});

test("permissões", async () => {
  const carlos = await login("carlos@docka.dev");
  assert.equal((await call("/integrations", { cookie: carlos })).status, 403);
  assert.equal(
    (await call("/integrations/edi-files/nope", { cookie: ana })).status,
    404,
  );
});
