import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";

import { createPortalApp } from "../src/portal-app.js";
import { createAuthorityPortalRouter } from "../src/modules/authority/authority-portal.routes.js";
import {
  InMemoryAuthorityPortalQueueRepository,
  PrismaAuthorityPortalQueueRepository,
} from "../src/modules/authority/authority-portal-queue.repository.js";
import { AuthorityPortalQueueService } from "../src/modules/authority/authority-portal-queue.service.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import { toPresentationDetailDto, toPresentationHistoryDto } from "../src/modules/impound/impound.presentation.dto.js";
import { readLegacyPresentationClosure, readLegacyPresentationNotice } from "../src/modules/impound/impound.presentation.types.js";
import { getMemoryPresentationRepositoryForTests } from "../src/modules/impound/impound.presentation.service.js";
import { AntiAbuse, AUTHORITY_ANTI_ABUSE_DEFAULTS, InMemoryPortalAccessLogRepository, signAuthoritySession } from "../src/modules/portal-shared/index.js";

const now = new Date("2026-12-26T15:00:00Z");
const before = new Date("2026-12-25T15:00:00Z");
const after = new Date("2026-12-27T15:00:00Z");
const sessionSecret = "test-presentations-authority-session-secret";
const marker = "PRIVATE-08C";
const publicKeys = ["dueAt", "overdue", "presentationId", "processId", "state", "vehiclePlate"];
const historyKeys = ["occurredAt", "state", "type"];
const base = "/portal/v1/authority/presentations";

async function setup(t: TestContext, noUnit = false) {
  let clock = now.getTime();
  const tenantId = randomUUID();
  const rootId = randomUUID();
  const childId = randomUUID();
  const sisterId = randomUUID();
  const credentialId = randomUUID();
  const credential = { status: "ACTIVE", authorityUnitId: noUnit ? null : rootId };
  const memory = new InMemoryAuthorityPortalQueueRepository();
  // Sem unidade, o adaptador real deve retornar vazio antes de abrir uma transação.
  const queue = noUnit ? new PrismaAuthorityPortalQueueRepository({} as never) : memory;
  const service = new AuthorityPortalQueueService({
    tenantId, queue,
    credentials: { findById: async () => credential },
    units: { descendantUnitIds: async () => [rootId, childId] },
    accessLog: new InMemoryPortalAccessLogRepository(),
    antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS),
    logSecret: "test-presentations-log-secret",
    sessionSecret,
    minLatencyMs: 0,
    now: () => clock,
  });
  const router = createAuthorityPortalRouter(undefined, undefined, undefined, undefined, undefined, async () => service);
  const server = createPortalApp({ authorityRouter: router }).listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await new Promise<void>(resolve => server.once("listening", resolve));
  const session = await signAuthoritySession({ credentialId }, { secret: sessionSecret });
  const repository = getMemoryPresentationRepositoryForTests();

  async function seed(unitId: string, dueAt: Date, state: "OPEN" | "NOTIFIED" | "PRESENTED" = "OPEN") {
    const processId = randomUUID();
    const serviceOrderId = randomUUID();
    const releaseId = randomUUID();
    getMemoryImpoundRepositoryForTests().seedProcessForTests({
      id: processId, tenantId, serviceOrderId, profileId: randomUUID(), vehiclePlate: "TST0A01",
      vehicleUnidentified: false, status: "RELEASED_FOR_REPAIR", originAuthority: marker + "-ORGAO",
      ownerName: marker + "-NOME", vehicleChassis: marker + "-CHASSI", vehicleRenavam: marker + "-RENAVAM",
      custodySeqHead: 0, createdAt: before, updatedAt: before,
    });
    memory.linkServiceOrderToUnit(serviceOrderId, unitId);
    repository.registerForRepairReleaseForTests({
      id: releaseId, tenantId, processId, kind: "FOR_REPAIR", status: "AUTHORIZED", repairDeadline: dueAt,
    });
    const row = await repository.createFromForRepairRelease({ tenantId, processId });
    if (state === "NOTIFIED") {
      const noticeId = randomUUID();
      repository.linkRepairNotice(row, noticeId);
      repository.setNotificationProvider(async (_tenant, requestedProcessId) => requestedProcessId === processId ? [{
        id: noticeId, tenantId, processId, kind: "REPAIR_PRESENTATION_OVERDUE", status: "ISSUED",
        issuedAt: before, dueAt, createdAt: before, updatedAt: before, createdBy: marker + "-AUTOR",
        issueNote: marker + "-AVISO", issueProofId: marker + "-ANEXO", recipientRef: marker + "-DESTINATARIO",
      }] : []);
    }
    if (state === "PRESENTED") {
      await repository.closeOpenForRelease({ tenantId, releaseId, presentedAt: before, actorId: marker + "-AUTOR" });
    }
    return { id: row.id, processId, serviceOrderId, releaseId };
  }

  async function get(suffix = "") {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${base}${suffix}`, {
      headers: { authorization: `Bearer ${session}` },
    });
    const body = await response.text();
    return { status: response.status, body, json: () => JSON.parse(body) };
  }
  return { tenantId, credential, rootId, childId, sisterId, memory, repository, seed, get, setNow: (value: Date) => { clock = value.getTime(); } };
}

test("M05-08c T-C01: portal filtra situação e pagina só apresentações da jurisdição", async t => {
  const ctx = await setup(t);
  const notified = await ctx.seed(ctx.childId, before, "NOTIFIED");
  const overdue = await ctx.seed(ctx.rootId, new Date(before.getTime() + 1));
  const equal = await ctx.seed(ctx.rootId, now);
  await ctx.seed(ctx.sisterId, before);
  const closed = await ctx.seed(ctx.childId, after, "PRESENTED");

  const first = (await ctx.get("?state=OVERDUE&limit=1")).json().data;
  assert.deepEqual([first.total, first.items[0]?.presentationId, first.items[0]?.state, first.items[0]?.overdue],
    [2, notified.id, "NOTIFIED", true]);
  const second = (await ctx.get("?state=OVERDUE&limit=1&offset=1")).json().data;
  assert.deepEqual([second.total, second.items[0]?.presentationId], [2, overdue.id]);
  const empty = (await ctx.get("?state=OVERDUE&limit=1&offset=2")).json().data;
  assert.deepEqual(empty, { items: [], total: 2, limit: 1, offset: 2, canUploadRepairPhotos: false });
  const open = (await ctx.get("?state=OPEN")).json().data;
  assert.deepEqual(open.items.map((row: { presentationId: string }) => row.presentationId), [equal.id]);
  assert.equal(open.items[0].overdue, false);
  assert.deepEqual((await ctx.get("?state=NOTIFIED")).json().data.items.map((row: { presentationId: string }) => row.presentationId), [notified.id]);
  assert.deepEqual((await ctx.get("?state=PRESENTED")).json().data.items.map((row: { presentationId: string }) => row.presentationId), [closed.id]);
  assert.equal((await ctx.get()).json().data.total, 3);
  assert.equal((await ctx.get("?state=INVALID")).status, 400);
  ctx.memory.linkServiceOrderToUnit(notified.serviceOrderId, ctx.sisterId);
  assert.equal((await ctx.get("?state=NOTIFIED")).json().data.total, 0);
});

test("T-08C-LIMITE: lista e detalhe vencem na virada do dia em São Paulo", async t => {
  const ctx = await setup(t);
  const dueAt = new Date("2026-12-26T12:00:00Z");
  const row = await ctx.seed(ctx.rootId, dueAt);
  const path = `/${row.processId}/${row.id}`;
  for (const [instant, state, overdue] of [
    [dueAt, "OPEN", false],
    [new Date(dueAt.getTime() + 1), "OPEN", false],
    [new Date("2026-12-27T02:59:59.999Z"), "OPEN", false],
    [new Date("2026-12-27T03:00:00.000Z"), "OVERDUE", true],
  ] as const) {
    ctx.setNow(instant);
    const list = (await ctx.get()).json().data;
    const filtered = (await ctx.get("?state=OVERDUE")).json().data;
    const detail = (await ctx.get(path)).json().data;
    assert.deepEqual([list.total, list.items[0]?.presentationId, list.items[0]?.state, list.items[0]?.overdue], [1, row.id, state, overdue]);
    assert.deepEqual([filtered.total, filtered.items.map((item: { presentationId: string }) => item.presentationId)],
      [overdue ? 1 : 0, overdue ? [row.id] : []]);
    assert.deepEqual([detail.presentationId, detail.state, detail.overdue], [row.id, state, overdue]);
  }
});

test("M05-08c T-C02: detalhe e histórico do portal usam allowlist sem PII", async t => {
  const ctx = await setup(t);
  const row = await ctx.seed(ctx.childId, before, "NOTIFIED");
  await ctx.repository.correct({
    tenantId: ctx.tenantId, processId: row.processId, presentationId: row.id, expectedVersion: 1,
    reason: marker + "-MOTIVO", actorId: marker + "-AUTOR", occurredAt: now,
    patch: { note: marker + "-NOTA", repair: marker + "-REPARO", ownerDocument: marker + "-DOCUMENTO",
      ownerCnh: marker + "-CNH", ownerPhone: marker + "-TELEFONE", ownerStreet: marker + "-ENDERECO" },
  });
  const path = `/${row.processId}/${row.id}`;
  const detail = await ctx.get(path);
  assert.equal(detail.status, 200);
  assert.deepEqual(Object.keys(detail.json().data).sort(), publicKeys);
  const list = await ctx.get();
  assert.deepEqual(Object.keys(list.json().data.items[0]).sort(), publicKeys);
  const history = await ctx.get(path + "/history");
  const print = await ctx.get(path + "/print");
  assert.equal(history.status, 200);
  assert.equal(print.status, 200);
  assert.deepEqual(print.json(), history.json());
  assert.deepEqual(Object.keys(history.json().data).sort(), ["items"]);
  const items = history.json().data.items;
  assert.equal(items.length, 3);
  for (const item of items) assert.deepEqual(Object.keys(item).sort(), historyKeys);
  assert.deepEqual(items.filter((item: { type: string }) => item.type === "NOTIFIED"), [{
    type: "NOTIFIED", occurredAt: before.toISOString(), state: "NOTIFIED",
  }]);
  for (const response of [detail, list, history, print]) {
    for (const secret of [marker, ctx.tenantId, row.releaseId]) assert.ok(!response.body.includes(secret), secret);
  }
  const missing = await ctx.get(`/${row.processId}/${randomUUID()}/history`);
  ctx.memory.linkServiceOrderToUnit(row.serviceOrderId, ctx.sisterId);
  const outside = await ctx.get(path + "/history");
  assert.deepEqual([outside.status, outside.body], [404, missing.body]);
  assert.equal((await ctx.get(path)).status, 404);
  assert.equal((await ctx.get(path + "/print")).status, 404);
});

test("M05-08c T-C03: credencial sem unidade devolve vazio e inativa é recusada", async t => {
  const ctx = await setup(t, true);
  const path = `/${randomUUID()}/${randomUUID()}`;
  assert.deepEqual((await ctx.get("?state=OVERDUE")).json().data, { items: [], total: 0, limit: 20, offset: 0, canUploadRepairPhotos: false });
  // A permissão de envio de foto chega junto com a lista, lida da credencial a cada consulta.
  Object.assign(ctx.credential, { canUploadPhotos: true });
  assert.equal((await ctx.get("")).json().data.canUploadRepairPhotos, true);
  Object.assign(ctx.credential, { canUploadPhotos: false });
  assert.equal((await ctx.get("")).json().data.canUploadRepairPhotos, false);
  ctx.credential.status = "SUSPENDED";
  for (const suffix of ["", path, path + "/history", path + "/print"]) {
    assert.equal((await ctx.get(suffix)).status, 401);
  }
});

test("M05-08b T-E14-04: aviso versionado sem comprovante, emissão vinculada e baixa ERP posterior", () => {
  const presentation = {
    id: "presentation", tenantId: "tenant", processId: "process", releaseId: "release",
    dueAt: before, version: 2, createdAt: before, updatedAt: now,
  };
  const snapshot = { notified: true, notifiedAt: null };
  const historical = { presentation, versions: [], legacyNotice: readLegacyPresentationNotice(snapshot) };
  const expected = {
    kind: "NOTIFIED", occurredAt: null, actorId: null, reason: null, proofId: null,
    originLabel: "importado do sistema antigo",
  };
  const checkHistoricalNotice = (evidence: typeof historical) => {
    const detail = toPresentationDetailDto(evidence, now);
    assert.equal(detail.state, "NOTIFIED");
    assert.equal(detail.overdue, true);
    assert.equal(detail.notification, null);
    assert.deepEqual(detail.acts, [expected]);
  };
  checkHistoricalNotice(historical);
  assert.throws(() => checkHistoricalNotice({ ...historical, legacyNotice: readLegacyPresentationNotice({ ...snapshot, notified: false }) }), {
    code: "ERR_ASSERTION", actual: "OVERDUE", expected: "NOTIFIED",
  });

  const issued = {
    ...historical,
    notification: { id: "issued", status: "ISSUED" as const, issuedAt: before, proofId: "notice-proof" },
  };
  const issuedActs = toPresentationDetailDto(issued, now).acts;
  assert.deepEqual(issuedActs, [{
    kind: "NOTIFIED", occurredAt: before.toISOString(), actorId: null, reason: null, proofId: "notice-proof",
  }]);

  const closed = toPresentationHistoryDto({
    ...historical,
    presentation: {
      ...presentation, presentedAt: now, presentedBy: "erp-author",
      presentedReason: "Baixa confirmada", closureProofId: "closure-proof",
    },
  });
  assert.equal(closed.state, "PRESENTED");
  assert.deepEqual(closed.acts, [expected, {
    kind: "PRESENTED", occurredAt: now.toISOString(), actorId: "erp-author",
    reason: "Baixa confirmada", proofId: "closure-proof",
  }]);

  const importedClosure = toPresentationDetailDto({
    ...historical,
    presentation: { ...presentation, voidedAt: now, voidedBy: "batch-actor", voidReason: "observação do mestre" },
    legacyClosure: readLegacyPresentationClosure({
      closure: "VOIDED", voidedAt: null, voidedBy: null, voidReason: null, note: "observação do arquivo",
    }),
  }, now);
  assert.equal(importedClosure.state, "VOIDED");
  assert.equal(importedClosure.voidedAt, null);
  assert.deepEqual(importedClosure.acts, [expected, {
    kind: "VOIDED", occurredAt: null, actorId: null, reason: null, proofId: null,
    originLabel: "importado do sistema antigo",
  }]);
});

test("P-1236: prazo de reapresentação vence depois do dia de São Paulo", async t => {
  const ctx = await setup(t);
  const pedido = await ctx.seed(ctx.rootId, new Date("2026-12-27T01:00:00Z"));
  ctx.setNow(new Date("2026-12-27T02:00:00Z"));
  const noDia = await ctx.get();
  assert.equal(noDia.status, 200);
  const item = noDia.json().data.items.find((row: { presentationId: string }) => row.presentationId === pedido.id);
  assert.deepEqual([item.state, item.overdue], ["OPEN", false]);
  ctx.setNow(new Date("2026-12-27T03:00:00Z"));
  const noDiaSeguinte = await ctx.get();
  const vencido = noDiaSeguinte.json().data.items.find((row: { presentationId: string }) => row.presentationId === pedido.id);
  assert.deepEqual([vencido.state, vencido.overdue], ["OVERDUE", true]);
});
