import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { presentationAct, storedPresentationProof } from "./helpers/presentation-proof.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { createMemoryNotificationService, getMemoryNotificationRepositoryForTests, resetNotificationRuntimeForTests } from "../src/modules/impound/impound.notifications.service.js";
import { createMemoryPresentationService, getMemoryPresentationRepositoryForTests, resetPresentationRuntimeForTests } from "../src/modules/impound/impound.presentation.service.js";
import { PresentationError, type PresentationActorContext } from "../src/modules/impound/impound.presentation.types.js";
import { toPresentationListDto } from "../src/modules/impound/impound.presentation.dto.js";
import { createMemoryImpoundDocumentService, getMemoryImpoundDocumentRepositoryForTests, resetImpoundDocumentRuntimeForTests } from "../src/modules/impound/impound.document.service.js";
import { InMemoryAuthorityPortalQueueRepository } from "../src/modules/authority/authority-portal-queue.repository.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";

function actor(tenantId = randomUUID()): PresentationActorContext {
  const user: PresentationActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:transition", "release:process"] };
  void getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId: user.userId, actorUserId: user.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  return user;
}

function processRow(tenantId: string, status: ImpoundProcess["status"] = "RELEASED_FOR_REPAIR"): ImpoundProcess {
  const now = new Date();
  return { id: randomUUID(), tenantId, vehiclePlate: "TST1A23", vehicleUnidentified: false, profileId: randomUUID(), status, originAuthority: "Autoridade de teste", custodySeqHead: 0, createdAt: now, updatedAt: now };
}

function setup() {
  resetPresentationRuntimeForTests();
  resetNotificationRuntimeForTests();
  resetImpoundRuntimeForTests();
  const notification = createMemoryNotificationService();
  return { service: createMemoryPresentationService(notification), presentationRepo: getMemoryPresentationRepositoryForTests(), impoundRepo: getMemoryImpoundRepositoryForTests(), notificationRepo: getMemoryNotificationRepositoryForTests() };
}

function registerRelease(repository: ReturnType<typeof getMemoryPresentationRepositoryForTests>, row: ImpoundProcess, dueAt: Date): void {
  repository.registerForRepairReleaseForTests({ id: randomUUID(), tenantId: row.tenantId, processId: row.id, kind: "FOR_REPAIR", status: "AUTHORIZED", repairDeadline: dueAt });
}

test("reapresentação: somente liberação para reparo entra, com prazo derivado pelo servidor", async () => {
  const { service, presentationRepo, impoundRepo } = setup();
  const user = actor();
  const valid = processRow(user.tenantId);
  const invalid = processRow(user.tenantId, "ACTIVE_CUSTODY");
  impoundRepo.seedProcessForTests(valid);
  impoundRepo.seedProcessForTests(invalid);
  const dueAt = new Date("2026-12-10T12:00:00.000Z");
  registerRelease(presentationRepo, valid, dueAt);
  registerRelease(presentationRepo, invalid, dueAt);

  const created = await service.create(user, valid.id);
  assert.equal(created.dueAt.toISOString(), dueAt.toISOString());
  await assert.rejects(() => service.create(user, invalid.id), (error: unknown) => error instanceof PresentationError && error.reason === "process_not_released_for_repair");
});

test("reapresentação: baixa encerra obrigação, encadeia evento e não reabre custódia", async () => {
  const { service, presentationRepo, impoundRepo } = setup();
  const user = actor();
  const row = processRow(user.tenantId);
  impoundRepo.seedProcessForTests(row);
  registerRelease(presentationRepo, row, new Date("2026-12-10T12:00:00.000Z"));
  const created = await service.create(user, row.id);
  const completed = await service.complete(user, row.id, created.id, await presentationAct(user.tenantId, created.id, new Date("2026-12-09T09:00:00.000Z")));

  assert.equal(completed.presentedBy, user.userId);
  assert.equal((await impoundRepo.findProcessById(user.tenantId, row.id))?.status, "RELEASED_FOR_REPAIR");
  const events = await impoundRepo.listEvents(user.tenantId, row.id);
  assert.equal(events.at(-1)?.type, "PRESENTATION");
  assert.equal((events.at(-1)?.payload as { event?: string }).event, "presented");
});

test("reapresentação: vencida gera notificação uma única vez", async () => {
  const { service, presentationRepo, impoundRepo, notificationRepo } = setup();
  const user = actor();
  const row = processRow(user.tenantId);
  impoundRepo.seedProcessForTests(row);
  registerRelease(presentationRepo, row, new Date("2026-12-01T00:00:00.000Z"));
  await service.create(user, row.id);

  assert.equal(await service.markOverdueTenant(user.tenantId, new Date("2026-12-02T00:00:00.000Z")), 1);
  assert.equal(await service.markOverdueTenant(user.tenantId, new Date("2026-12-03T00:00:00.000Z")), 0);
  const trail = await notificationRepo.listNotifications({ tenantId: user.tenantId, processId: row.id });
  assert.equal(trail.length, 1);
  assert.equal(trail[0].kind, "REPAIR_PRESENTATION_OVERDUE");
  assert.equal(trail[0].status, "DUE");
});

test("reapresentação: anulação é lógica, exige motivo e preserva isolamento por organização", async () => {
  const { service, presentationRepo, impoundRepo } = setup();
  const owner = actor();
  const outsider = actor();
  const row = processRow(owner.tenantId);
  impoundRepo.seedProcessForTests(row);
  registerRelease(presentationRepo, row, new Date("2026-12-10T12:00:00.000Z"));
  const created = await service.create(owner, row.id);

  await assert.rejects(() => service.void(owner, row.id, created.id, { reason: "" }), (error: unknown) => error instanceof PresentationError && error.reason === "invalid_void_reason");
  const voided = await service.void(owner, row.id, created.id, { ...await presentationAct(owner.tenantId, created.id, new Date("2026-12-02T10:00:00.000Z")), reason: "Obrigação registrada em duplicidade" });
  assert.equal(voided.voidReason, "Obrigação registrada em duplicidade");
  assert.equal((await service.list(owner, { state: "VOIDED" })).total, 1);
  assert.equal((await service.list(outsider, {})).total, 0);
});

test("reapresentação: termo usa tipo próprio e versões preservam o retrato anterior", async () => {
  resetImpoundDocumentRuntimeForTests();
  const service = createMemoryImpoundDocumentService();
  const repository = getMemoryImpoundDocumentRepositoryForTests();
  const user = actor();
  const processId = randomUUID();
  repository.registerProcessForTests(user.tenantId, processId);
  repository.registerRepairPresentationForTests(user.tenantId, processId, { dueAt: new Date("2026-12-10T12:00:00.000Z") });
  const first = await service.createDocument(user, processId, { documentType: "REPAIR_PRESENTATION_TERM", title: "Termo de reapresentação" });
  const second = await service.createDocumentVersion(user, processId, first.documentId, { reason: "Correção formal" });
  assert.deepEqual(first.payload, { dueAt: "2026-12-10T12:00:00.000Z", presentedAt: null });
  assert.equal(second.version, 2);
  assert.equal((await service.listDocumentVersions(user, processId, first.documentId)).length, 2);
});

// ── B-LEG-M08-05 (Emenda 4, E4.6) — reapresentação × notificação: T-P1 a T-P4 (só acréscimo) ────────────────
// Processo liberado para reparo com a obrigação de reapresentar em `dueAt`.
async function presentationScene(dueAt: Date, tenantId?: string) {
  const env = setup();
  const user = actor(tenantId);
  const notifier = { ...user, permissions: ["impound:read", "impound:notify"] } as PresentationActorContext;
  const add = async (due: Date = dueAt) => {
    const row = processRow(user.tenantId);
    env.impoundRepo.seedProcessForTests(row);
    registerRelease(env.presentationRepo, row, due);
    const presentation = await env.service.create(user, row.id);
    return { row, presentation };
  };
  const notificationOf = async (processId: string) =>
    (await env.notificationRepo.listNotifications({ tenantId: user.tenantId, processId })).find((item) => item.kind === "REPAIR_PRESENTATION_OVERDUE");
  const idsOf = (result: { items: ReadonlyArray<{ presentation: { id: string } }> }) => result.items.map((item) => item.presentation.id).sort();
  return { ...env, user, notifier, notification: createMemoryNotificationService(), add, notificationOf, idsOf };
}

test("T-P1 reapresentação vencida → marcada devida → emitida com observação: o item traz notification.status = ISSUED e a nota; notified=true devolve, notified=false não", async () => {
  const dueAt = new Date("2026-12-01T00:00:00.000Z");
  const now = new Date("2026-12-05T00:00:00.000Z");
  const scene = await presentationScene(dueAt);
  const notified = await scene.add();
  const pending = await scene.add();
  assert.equal(await scene.service.markOverdueTenant(scene.user.tenantId, new Date("2026-12-02T00:00:00.000Z")), 2);

  // Antes da emissão: a notificação existe (DEVIDA), mas a obrigação ainda não conta como notificada.
  const before = await scene.service.list(scene.user, { notified: "true" }, now);
  assert.equal(before.total, 0);
  const due = (await scene.notificationOf(notified.row.id))!;
  assert.equal(due.status, "DUE");
  await scene.notification.issue(scene.notifier, notified.row.id, due.id, {
    channel: "IN_PERSON",
    issued_at: "2026-12-03T12:00:00.000Z",
    note: "Proprietario avisado no balcao",
    proofId: await storedPresentationProof(scene.user.tenantId, due.id, "process_notification"),
  });

  const all = await scene.service.list(scene.user, {}, now);
  const item = all.items.find((entry) => entry.presentation.id === notified.presentation.id)!;
  assert.deepEqual(
    { id: item.notification?.id, status: item.notification?.status, note: item.notification?.note, channel: item.notification?.channel, issuedAt: item.notification?.issuedAt?.toISOString() },
    { id: due.id, status: "ISSUED", note: "Proprietario avisado no balcao", channel: "IN_PERSON", issuedAt: "2026-12-03T12:00:00.000Z" },
  );
  assert.equal(all.items.find((entry) => entry.presentation.id === pending.presentation.id)?.notification?.status, "DUE");

  const yes = await scene.service.list(scene.user, { notified: "true" }, now);
  assert.deepEqual(scene.idsOf(yes), [notified.presentation.id], "notified=true devolve só a notificada");
  assert.equal(yes.total, 1);
  const no = await scene.service.list(scene.user, { notified: "false" }, now);
  assert.deepEqual(scene.idsOf(no), [pending.presentation.id], "notified=false não devolve a notificada");
  assert.equal(no.total, 1);
  assert.deepEqual(scene.idsOf(await scene.service.list(scene.user, { state: "OVERDUE", notified: "true" }, now)), [notified.presentation.id]);
});

test("T-P2 apresentada depois de notificada: state=PRESENTED&notified=true devolve; a apresentada sem notificação não entra", async () => {
  const dueAt = new Date("2026-12-01T00:00:00.000Z");
  const now = new Date("2026-12-10T00:00:00.000Z");
  const scene = await presentationScene(dueAt);
  const notified = await scene.add();
  const quiet = await scene.add();
  // Só a primeira é marcada e emitida: a segunda é apresentada sem nunca ter sido notificada.
  const marked = await scene.notification.markRepairPresentationOverdue(scene.user.tenantId, notified.row.id, dueAt, new Date("2026-12-02T00:00:00.000Z"));
  assert.ok(marked);
  const due = (await scene.notificationOf(notified.row.id))!;
  await scene.notification.issue(scene.notifier, notified.row.id, due.id, {
    channel: "IN_PERSON", issued_at: "2026-12-03T12:00:00.000Z", reason: "Aviso emitido",
    proofId: await storedPresentationProof(scene.user.tenantId, due.id, "process_notification"),
  });
  await scene.service.complete(scene.user, notified.row.id, notified.presentation.id, await presentationAct(scene.user.tenantId, notified.presentation.id, new Date("2026-12-06T09:00:00.000Z")));
  await scene.service.complete(scene.user, quiet.row.id, quiet.presentation.id, await presentationAct(scene.user.tenantId, quiet.presentation.id, new Date("2026-12-06T10:00:00.000Z")));

  const both = await scene.service.list(scene.user, { state: "PRESENTED" }, now);
  assert.deepEqual(scene.idsOf(both), [notified.presentation.id, quiet.presentation.id].sort(), "controle: as duas estão apresentadas");
  const yes = await scene.service.list(scene.user, { state: "PRESENTED", notified: "true" }, now);
  assert.deepEqual(scene.idsOf(yes), [notified.presentation.id]);
  assert.equal(yes.total, 1);
  assert.equal(yes.items[0]?.notification?.status, "ISSUED");
  const no = await scene.service.list(scene.user, { state: "PRESENTED", notified: "false" }, now);
  assert.deepEqual(scene.idsOf(no), [quiet.presentation.id], "a apresentada sem notificação só aparece em notified=false");
  assert.equal(no.items[0]?.notification, undefined);
});

test("T-P3 notificação de OUTRO vencimento no mesmo processo não marca a obrigação como notificada; a do mesmo vencimento marca", async () => {
  const dueAt = new Date("2026-12-01T00:00:00.000Z");
  const otherDue = new Date("2026-11-01T00:00:00.000Z");
  const now = new Date("2026-12-05T00:00:00.000Z");
  const scene = await presentationScene(dueAt);
  const mismatched = await scene.add();
  const matched = await scene.add();
  // No processo 1, a notificação de reapresentação vencida é de OUTRO vencimento (uma obrigação anterior).
  assert.ok(await scene.notification.markRepairPresentationOverdue(scene.user.tenantId, mismatched.row.id, otherDue, new Date("2026-11-02T00:00:00.000Z")));
  // No processo 2, é do MESMO vencimento.
  assert.ok(await scene.notification.markRepairPresentationOverdue(scene.user.tenantId, matched.row.id, dueAt, new Date("2026-12-02T00:00:00.000Z")));
  for (const target of [mismatched, matched]) {
    const due = (await scene.notificationOf(target.row.id))!;
    await scene.notification.issue(scene.notifier, target.row.id, due.id, {
      channel: "IN_PERSON", issued_at: "2026-12-03T12:00:00.000Z", reason: "Aviso emitido",
      proofId: await storedPresentationProof(scene.user.tenantId, due.id, "process_notification"),
    });
    assert.equal((await scene.notificationOf(target.row.id))?.status, "ISSUED");
  }
  const all = await scene.service.list(scene.user, {}, now);
  assert.equal(all.items.find((entry) => entry.presentation.id === mismatched.presentation.id)?.notification, undefined, "outro vencimento: a obrigação não é notificada");
  assert.equal(all.items.find((entry) => entry.presentation.id === matched.presentation.id)?.notification?.status, "ISSUED");
  assert.deepEqual(scene.idsOf(await scene.service.list(scene.user, { notified: "true" }, now)), [matched.presentation.id]);
  assert.deepEqual(scene.idsOf(await scene.service.list(scene.user, { notified: "false" }, now)), [mismatched.presentation.id]);
});

test("T-P4 notified=talvez → 400 invalid_notified; true e false (texto ou booleano) são aceitos", async () => {
  const scene = await presentationScene(new Date("2026-12-01T00:00:00.000Z"));
  await scene.add();
  for (const value of ["talvez", "1", "sim", "TRUE", 0])
    await assert.rejects(
      () => scene.service.list(scene.user, { notified: value }),
      (error: unknown) => error instanceof PresentationError && error.statusCode === 400 && error.reason === "invalid_notified",
      `notified=${String(value)}`,
    );
  for (const value of ["true", "false", true, false, "", undefined]) assert.ok((await scene.service.list(scene.user, { notified: value })).total >= 0);
});
// ── B-FIX-M08-05-TETO-10000 — T-01 a T-05 (regressões de comportamento em memória) ────────────────
type Scene = Awaited<ReturnType<typeof presentationScene>>;

async function markDueOnly(scene: Scene, processId: string, dueAt: Date, markNow = new Date("2026-12-02T00:00:00.000Z")): Promise<void> {
  assert.ok(await scene.notification.markRepairPresentationOverdue(scene.user.tenantId, processId, dueAt, markNow));
}

async function issueNotification(scene: Scene, processId: string, dueAt: Date, markNow = new Date("2026-12-02T00:00:00.000Z")): Promise<void> {
  await markDueOnly(scene, processId, dueAt, markNow);
  const notification = (await scene.notificationOf(processId))!;
  assert.equal(notification.status, "DUE");
  await scene.notification.issue(scene.notifier, processId, notification.id, {
    channel: "IN_PERSON", issued_at: markNow.toISOString(), reason: "Aviso emitido",
    proofId: await storedPresentationProof(scene.user.tenantId, notification.id, "process_notification"),
  });
}

test("T-01 notified=true com mais de uma página de resultados: páginas disjuntas e total sem arredondamento", async () => {
  const dueAt = new Date("2026-12-01T00:00:00.000Z");
  const now = new Date("2026-12-10T00:00:00.000Z");
  const scene = await presentationScene(dueAt);
  const issued: string[] = [];
  for (let index = 0; index < 3; index += 1) {
    const entry = await scene.add(new Date(dueAt.getTime() + index));
    await issueNotification(scene, entry.row.id, new Date(dueAt.getTime() + index));
    issued.push(entry.presentation.id);
  }
  const first = await scene.service.list(scene.user, { notified: "true", page: 1, page_size: 2 }, now);
  const second = await scene.service.list(scene.user, { notified: "true", page: 2, page_size: 2 }, now);
  assert.deepEqual(first.items.map((item) => item.presentation.id), [issued[0], issued[1]]);
  assert.deepEqual(second.items.map((item) => item.presentation.id), [issued[2]]);
  assert.equal(first.total, 3);
  assert.equal(second.total, 3);
});

test("T-02 notified=false devolve apenas as não emitidas (DUE e sem notificação)", async () => {
  const dueAt = new Date("2026-12-01T00:00:00.000Z");
  const now = new Date("2026-12-10T00:00:00.000Z");
  const scene = await presentationScene(dueAt);
  const issuedItem = await scene.add(dueAt);
  const dueItem = await scene.add(dueAt);
  const quietItem = await scene.add(dueAt);
  await issueNotification(scene, issuedItem.row.id, dueAt);
  await markDueOnly(scene, dueItem.row.id, dueAt);

  const no = await scene.service.list(scene.user, { notified: "false" }, now);
  assert.deepEqual(scene.idsOf(no), [dueItem.presentation.id, quietItem.presentation.id].sort());
  assert.equal(no.total, 2);
  const yes = await scene.service.list(scene.user, { notified: "true" }, now);
  assert.deepEqual(scene.idsOf(yes), [issuedItem.presentation.id]);
  assert.equal(yes.total, 1);
});

test("T-03 total com notified reflete o count real das filtradas, não o total geral", async () => {
  const dueAt = new Date("2026-12-01T00:00:00.000Z");
  const now = new Date("2026-12-10T00:00:00.000Z");
  const scene = await presentationScene(dueAt);
  const firstIssued = await scene.add(dueAt);
  const secondIssued = await scene.add(dueAt);
  const dueItem = await scene.add(dueAt);
  const quietItem = await scene.add(dueAt);
  await issueNotification(scene, firstIssued.row.id, dueAt);
  await issueNotification(scene, secondIssued.row.id, dueAt);
  await markDueOnly(scene, dueItem.row.id, dueAt);

  const all = await scene.service.list(scene.user, {}, now);
  assert.equal(all.total, 4);
  const yes = await scene.service.list(scene.user, { notified: "true" }, now);
  assert.equal(yes.total, 2);
  assert.deepEqual(scene.idsOf(yes), [firstIssued.presentation.id, secondIssued.presentation.id].sort());
  const no = await scene.service.list(scene.user, { notified: "false" }, now);
  assert.equal(no.total, 2);
  assert.deepEqual(scene.idsOf(no), [dueItem.presentation.id, quietItem.presentation.id].sort());
});

test("T-04 notified + state combina os dois filtros e o total é o da interseção", async () => {
  const past = new Date("2026-12-01T00:00:00.000Z");
  const future = new Date("2026-12-20T00:00:00.000Z");
  const now = new Date("2026-12-10T00:00:00.000Z");
  const scene = await presentationScene(past);
  const pastIssued = await scene.add(past);
  const pastDue = await scene.add(past);
  const futureIssued = await scene.add(future);
  await issueNotification(scene, pastIssued.row.id, past);
  await markDueOnly(scene, pastDue.row.id, past);
  // A futura é marcada devida e emitida num relógio posterior ao vencimento; em `now` ela ainda é OPEN.
  await issueNotification(scene, futureIssued.row.id, future, new Date("2026-12-21T00:00:00.000Z"));

  const overdueNotified = await scene.service.list(scene.user, { state: "OVERDUE", notified: "true" }, now);
  assert.deepEqual(scene.idsOf(overdueNotified), [pastIssued.presentation.id]);
  assert.equal(overdueNotified.total, 1);
  const overdueNotNotified = await scene.service.list(scene.user, { state: "OVERDUE", notified: "false" }, now);
  assert.deepEqual(scene.idsOf(overdueNotNotified), [pastDue.presentation.id]);
  assert.equal(overdueNotNotified.total, 1);
  const openNotified = await scene.service.list(scene.user, { state: "OPEN", notified: "true" }, now);
  assert.deepEqual(scene.idsOf(openNotified), [futureIssued.presentation.id]);
});

test("T-05 sem notified a paginação continua igual (página 2 devolve os itens seguintes)", async () => {
  const dueAt = new Date("2026-12-01T00:00:00.000Z");
  const now = new Date("2026-12-10T00:00:00.000Z");
  const scene = await presentationScene(dueAt);
  const added = [];
  for (let index = 0; index < 4; index += 1) {
    const entry = await scene.add(new Date(dueAt.getTime() + index));
    added.push(entry.presentation.id);
  }
  const first = await scene.service.list(scene.user, { page: 1, page_size: 2 }, now);
  const second = await scene.service.list(scene.user, { page: 2, page_size: 2 }, now);
  assert.deepEqual(first.items.map((item) => item.presentation.id), [added[0], added[1]]);
  assert.deepEqual(second.items.map((item) => item.presentation.id), [added[2], added[3]]);
  assert.equal(first.total, 4);
  assert.equal(second.total, 4);
});
test("M05-08a atraso independente respeita prazo exato e encerramento", async () => {
  const scene = await presentationScene(new Date("2026-12-01T00:00:00.000Z"));
  const first = await scene.add();
  const second = await scene.add(new Date("2026-12-02T00:00:00.000Z"));
  const now = new Date("2026-12-02T00:00:00.000Z");
  const before = await scene.service.list(scene.user, {}, now);
  const rows = before.items as ReadonlyArray<(typeof before.items)[number] & { overdue?: boolean }>;
  assert.equal(rows.find((item) => item.presentation.id === first.presentation.id)?.overdue, true);
  assert.equal(rows.find((item) => item.presentation.id === second.presentation.id)?.overdue, false);
  const publicRows = toPresentationListDto(before).items as ReadonlyArray<{ id: string; overdue?: boolean }>;
  assert.equal(publicRows.find((item) => item.id === first.presentation.id)?.overdue, true);
  assert.equal(publicRows.find((item) => item.id === second.presentation.id)?.overdue, false);
  await scene.service.complete(scene.user, first.row.id, first.presentation.id, await presentationAct(scene.user.tenantId, first.presentation.id, now));
  const after = await scene.service.list(scene.user, {}, now);
  assert.equal((after.items.find((item) => item.presentation.id === first.presentation.id) as { overdue?: boolean })?.overdue, false);
});

test("M05-08a filtro de atraso combina emissão, limite e paginação antes da contagem", async () => {
  const past = new Date("2026-12-01T00:00:00.000Z");
  const now = new Date("2026-12-10T00:00:00.000Z");
  const scene = await presentationScene(past);
  const notified = await scene.add(past);
  const first = await scene.add(new Date(past.getTime() + 1));
  const second = await scene.add(new Date(past.getTime() + 2));
  const atBoundary = await scene.add(now);
  const closed = await scene.add(new Date(past.getTime() + 3));
  await issueNotification(scene, notified.row.id, past);
  await scene.service.complete(scene.user, closed.row.id, closed.presentation.id, await presentationAct(scene.user.tenantId, closed.presentation.id, now));

  const allOverdue = await scene.service.list(scene.user, { overdue: "true" }, now);
  assert.equal(allOverdue.total, 3);
  assert.deepEqual(scene.idsOf(allOverdue), [notified.presentation.id, first.presentation.id, second.presentation.id].sort());
  const page1 = await scene.service.list(scene.user, { overdue: "true", notified: "false", page: 1, page_size: 1 }, now);
  const page2 = await scene.service.list(scene.user, { overdue: true, notified: false, page: 2, page_size: 1 }, now);
  assert.equal(page1.total, 2);
  assert.equal(page2.total, 2);
  assert.deepEqual(page1.items.map((item) => item.presentation.id), [first.presentation.id]);
  assert.deepEqual(page2.items.map((item) => item.presentation.id), [second.presentation.id]);
  const notOverdue = await scene.service.list(scene.user, { overdue: "false" }, now);
  assert.deepEqual(scene.idsOf(notOverdue), [atBoundary.presentation.id, closed.presentation.id].sort());
  await assert.rejects(() => scene.service.list(scene.user, { overdue: "talvez" }, now),
    (error: unknown) => error instanceof PresentationError && error.statusCode === 400 && error.reason === "invalid_overdue");
});

test("M05-08a encerramento exige autor da sessão e não grava em caso de ausência", async () => {
  const scene = await presentationScene(new Date("2026-12-01T00:00:00.000Z"));
  const toComplete = await scene.add();
  const toVoid = await scene.add();
  const anonymous = { ...scene.user, userId: undefined } as unknown as PresentationActorContext;
  const withoutAuthor = (error: unknown) => error instanceof PresentationError && error.statusCode === 401 && error.reason === "authentication_required";
  const completeEvidence = await presentationAct(scene.user.tenantId, toComplete.presentation.id);
  const voidEvidence = await presentationAct(scene.user.tenantId, toVoid.presentation.id);
  await assert.rejects(() => scene.service.complete(anonymous, toComplete.row.id, toComplete.presentation.id, completeEvidence), withoutAuthor);
  await assert.rejects(() => scene.service.void(anonymous, toVoid.row.id, toVoid.presentation.id, voidEvidence), withoutAuthor);
  assert.equal((await scene.service.findById(scene.user.tenantId, toComplete.row.id, toComplete.presentation.id))?.presentedAt, undefined);
  assert.equal((await scene.service.findById(scene.user.tenantId, toVoid.row.id, toVoid.presentation.id))?.voidedAt, undefined);
  assert.equal((await scene.impoundRepo.listEvents(scene.user.tenantId, toComplete.row.id)).length, 0);
  assert.equal((await scene.impoundRepo.listEvents(scene.user.tenantId, toVoid.row.id)).length, 0);
  assert.equal((await scene.service.complete(scene.user, toComplete.row.id, toComplete.presentation.id, completeEvidence)).presentedBy, scene.user.userId);
  assert.equal((await scene.service.void(scene.user, toVoid.row.id, toVoid.presentation.id, voidEvidence)).voidedBy, scene.user.userId);
});

test("M05-08a T-A01: emissão distingue NOTIFIED de atraso e fechamento conserva a precedência", async () => {
  const deadline = new Date("2026-12-01T00:00:00.000Z");
  const now = new Date("2026-12-05T00:00:00.000Z");
  const scene = await presentationScene(deadline);
  const notified = await scene.add();
  const late = await scene.add();
  const open = await scene.add(now);
  await issueNotification(scene, notified.row.id, deadline);

  const result = await scene.service.list(scene.user, {}, now);
  assert.deepEqual(new Map(result.items.map(({ presentation, state, overdue }) =>
    [presentation.id, { state, overdue }])), new Map([
    [notified.presentation.id, { state: "NOTIFIED", overdue: true }],
    [late.presentation.id, { state: "OVERDUE", overdue: true }],
    [open.presentation.id, { state: "OPEN", overdue: false }],
  ]));
  const notifiedOnly = await scene.service.list(scene.user, { state: "NOTIFIED" }, now);
  assert.equal(notifiedOnly.total, 1);
  assert.deepEqual(scene.idsOf(notifiedOnly), [notified.presentation.id]);

  await scene.service.complete(scene.user, notified.row.id, notified.presentation.id, await presentationAct(scene.user.tenantId, notified.presentation.id, now));
  const closed = await scene.service.list(scene.user, { notified: true }, now);
  assert.equal(closed.total, 1);
  assert.equal(closed.items[0]?.state, "PRESENTED");
  assert.equal(closed.items[0]?.overdue, false);
});

test("M05-08a T-A13: correção conserva o aviso emitido e atualiza só o prazo do DUE", async () => {
  const deadline = new Date("2026-12-01T00:00:00.000Z");
  const now = new Date("2026-12-05T00:00:00.000Z");
  const future = new Date("2026-12-20T00:00:00.000Z");
  const scene = await presentationScene(deadline);
  const issued = await scene.add();
  const pending = await scene.add();
  assert.equal(await scene.service.markOverdueTenant(scene.user.tenantId, new Date("2026-12-02T00:00:00.000Z")), 2);
  const issuedNotice = (await scene.notificationOf(issued.row.id))!;
  const pendingNotice = (await scene.notificationOf(pending.row.id))!;
  await scene.notification.issue(scene.notifier, issued.row.id, issuedNotice.id, {
    channel: "IN_PERSON", issued_at: "2026-12-03T12:00:00.000Z", reason: "Aviso emitido",
    proofId: await storedPresentationProof(scene.user.tenantId, issuedNotice.id, "process_notification"),
  });
  const issuedBefore = await scene.notificationOf(issued.row.id);

  for (const entry of [issued, pending]) {
    await scene.service.correct(scene.user, entry.row.id, entry.presentation.id, {
      due_at: future.toISOString(), expected_version: 1, reason: "Novo prazo autorizado",
    }, now);
  }
  const after = await scene.service.list(scene.user, { state: "NOTIFIED" }, now);
  assert.equal(after.total, 1);
  assert.equal(after.items[0]?.notification?.id, issuedNotice.id);
  assert.equal(after.items[0]?.overdue, false);
  assert.deepEqual(await scene.notificationOf(issued.row.id), issuedBefore);
  assert.equal((await scene.notificationOf(pending.row.id))?.id, pendingNotice.id);
  assert.deepEqual((await scene.notificationOf(pending.row.id))?.dueAt, future);
});

test("M05-08a T-A14: fila antiga da autoridade continua mostrando obrigação notificada pendente", async () => {
  const dueAt = new Date("2026-12-01T00:00:00.000Z");
  const now = new Date("2026-12-05T00:00:00.000Z");
  const scene = await presentationScene(dueAt);
  const serviceOrderId = randomUUID();
  const unitId = randomUUID();
  const process = { ...processRow(scene.user.tenantId), serviceOrderId };
  scene.impoundRepo.seedProcessForTests(process);
  registerRelease(scene.presentationRepo, process, dueAt);
  const presentation = await scene.service.create(scene.user, process.id);
  await issueNotification(scene, process.id, dueAt);

  const portal = new InMemoryAuthorityPortalQueueRepository();
  portal.linkServiceOrderToUnit(serviceOrderId, unitId);
  const input = { tenantId: scene.user.tenantId, unitIds: [unitId], now, offset: 0, limit: 1 };
  const page = await portal.listPresentations(input);
  assert.equal(page.total, 1);
  assert.deepEqual(page.items, [{
    presentationId: presentation.id, processId: process.id, vehiclePlate: process.vehiclePlate,
    dueAt, state: "NOTIFIED", overdue: true,
  }]);
  await scene.service.complete(scene.user, process.id, presentation.id, await presentationAct(scene.user.tenantId, presentation.id, now));
  assert.deepEqual(await portal.listPresentations(input), { items: [], total: 0 });
});

test("M05-08a T-A02: filtros e paginação usam a mesma consulta e desempate por id", async () => {
  const due = new Date("2026-11-10T12:00:00Z");
  const now = new Date("2026-12-05T00:00:00Z");
  const scene = await presentationScene(due);
  const first = await scene.add();
  const second = await scene.add();
  const pending = [await scene.add(), await scene.add()];
  await scene.service.complete(scene.user, first.row.id, first.presentation.id, await presentationAct(scene.user.tenantId, first.presentation.id, due));
  await scene.service.complete(scene.user, second.row.id, second.presentation.id, await presentationAct(scene.user.tenantId, second.presentation.id, now));
  const ids = pending.map(({ presentation }) => presentation.id).sort();
  for (const page of [1, 2]) {
    const result = await scene.service.list(scene.user, { page, page_size: 1, overdue: true, notified: false }, now);
    assert.equal(result.total, 2);
    assert.equal(result.items[0].presentation.id, ids[page - 1]);
    assert.deepEqual(toPresentationListDto(result).summary, {
      overdueWithoutNotice: 2,
      monthly: [
        { month: "2026-11", onTime: 1, late: 0 },
        { month: "2026-12", onTime: 0, late: 1 },
      ],
    });
  }
  const outsider = await scene.service.list(actor(), {}, now);
  assert.deepEqual(outsider.summary, { overdueWithoutNotice: 0, monthly: [] });
});

test("M05-08a T-A06: correção cria versão e preserva o snapshot anterior", async () => {
  const due = new Date("2026-12-10T12:00:00Z");
  const scene = await presentationScene(due);
  const user = { ...scene.user, permissions: ["presentation:manage", "presentation:read", "parties:read_personal"] as const };
  const process = { ...processRow(user.tenantId), ownerName: "Pessoa sintética", vehicleColor: "Azul" };
  scene.impoundRepo.seedProcessForTests(process);
  registerRelease(scene.presentationRepo, process, due);
  const created = await scene.service.create(user, process.id);
  assert.equal((await scene.service.create(user, process.id)).id, created.id);
  const patch = { vehicleColor: "Verde", ownerName: "Atualizado", dueAt: "2026-12-15T12:00:00Z" };
  const correction = { patch, expectedVersion: 1, reason: "Correção do documento" };
  const limited = { ...user, permissions: ["presentation:read", "presentation:manage"] as const };
  await assert.rejects(scene.service.correct(limited, process.id, created.id, correction), { statusCode: 403 });
  assert.equal((await scene.service.findById(user.tenantId, process.id, created.id))?.version, 1);
  const updated = await scene.service.correct(user, process.id, created.id, correction);
  assert.equal(updated.version, 2);
  assert.equal(updated.dueAt.toISOString(), "2026-12-15T12:00:00.000Z");
  const history = await scene.service.history(user, process.id, created.id);
  assert.deepEqual(history.versions.map(v => [v.kind, v.version, v.snapshot.vehicleColor, v.snapshot.ownerName]), [
    ["ORIGINAL", 1, "Azul", "Pessoa sintética"], ["CORRECTION", 2, "Verde", "Atualizado"],
  ]);
  assert.equal(history.versions[1].previousVersionId, history.versions[0].id);
  assert.equal(history.versions[0].snapshot.dueAt, due.toISOString());
  assert.equal((await scene.service.list(user, {})).items[0].color, "Verde");
  assert.equal((await scene.impoundRepo.findProcessById(user.tenantId, process.id))?.vehicleColor, "Azul");
  await assert.rejects(scene.service.correct(user, process.id, created.id, correction), { statusCode: 409 });
  for (const invalid of [{}, { storageKey: "x" }, { ownerName: null, token: "x" }]) {
    await assert.rejects(scene.service.correct(user, process.id, created.id, { ...correction, expectedVersion: 2, patch: invalid }), { statusCode: 400 });
  }
  assert.equal((await scene.service.history(user, process.id, created.id)).versions.length, 2);
  await assert.rejects(scene.service.history(actor(), process.id, created.id), { statusCode: 404 });
});

test("M05-08a T-A04: falha no evento não confirma fechamento em memória", async (t) => {
  const scene = await presentationScene(new Date("2026-12-01T00:00:00Z"));
  const presented = await scene.add();
  const voided = await scene.add();
  t.mock.method(scene.impoundRepo, "appendEvent", async () => { throw new Error("Evento indisponível"); });
  const completeEvidence = await presentationAct(scene.user.tenantId, presented.presentation.id);
  const voidEvidence = await presentationAct(scene.user.tenantId, voided.presentation.id);
  await assert.rejects(scene.service.complete(scene.user, presented.row.id, presented.presentation.id, completeEvidence), /Evento indisponível/);
  await assert.rejects(scene.service.void(scene.user, voided.row.id, voided.presentation.id, voidEvidence), /Evento indisponível/);
  assert.deepEqual(await scene.service.findById(scene.user.tenantId, presented.row.id, presented.presentation.id), presented.presentation);
  assert.deepEqual(await scene.service.findById(scene.user.tenantId, voided.row.id, voided.presentation.id), voided.presentation);
});

test("reapresentação: criação e correção exigem autor autenticado", async () => {
  const { service, presentationRepo, impoundRepo } = setup();
  const user = actor();
  const row = processRow(user.tenantId);
  impoundRepo.seedProcessForTests(row);
  registerRelease(presentationRepo, row, new Date("2026-12-10T12:00:00.000Z"));
  const created = await service.create(user, row.id);
  const anonymous = { ...user, userId: "" };
  const unauthorized = (error: unknown) => error instanceof PresentationError && error.statusCode === 401;
  const results = await Promise.allSettled([
    service.create(anonymous, row.id),
    service.correct(anonymous, row.id, created.id, { due_at: "2026-12-11T12:00:00.000Z", reason: "Correção de prazo", expected_version: 1 }),
  ]);
  assert.deepEqual(results.map((result) => result.status === "rejected" && unauthorized(result.reason)), [true, true]);

});

test("alcance efetivo do administrador é usado na listagem de reapresentações", async () => {
  const user = actor();
  let observed: unknown;
  const repository = { list: async (query: { scope: unknown }) => { observed = query.scope; return { items: [], total: 0 }; } };
  const effective = { organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() };
  const scopes = { listByUserForTenant: async () => [], readEffectiveReachForTenant: async () => effective };
  const { PresentationService } = await import("../src/modules/impound/impound.presentation.service.js");
  const service = new PresentationService(repository as never, undefined, undefined, scopes);
  await service.list(user, {});
  assert.equal(observed, effective);
});

test("vencimento ocorre somente após o fim do dia em São Paulo", async () => {
  const { derivePresentationState } = await import("../src/modules/impound/impound.presentation.repository.js");
  const row = { dueAt: new Date("2026-12-10T12:00:00Z"), voidedAt: null, presentedAt: null } as never;
  assert.equal(derivePresentationState(row, new Date("2026-12-11T02:59:59Z")), "OPEN");
  assert.equal(derivePresentationState(row, new Date("2026-12-11T03:00:00Z")), "OVERDUE");
});

test("rotas de criação e anulação de reapresentação separam por pátio", async () => {
  const { YARD_AREAS } = await import("../src/modules/navigation/yard-areas.js");
  for (const route of ["POST /impound-processes/:processId/presentations", "POST /impound-processes/:processId/presentations/:presentationId/void"]) {
    assert.equal(YARD_AREAS.find((entry) => `${entry.method} ${entry.pattern}` === route)?.class, "SEPARA");
  }
});

test("administrador com pátio gravado conserva recorte na listagem", async () => {
  const user = actor();
  const yard = randomUUID();
  const other = randomUUID();
  const { effectiveReachFromRows } = await import("../src/modules/core-saas/access-scope/effective-reach.js");
  const scope = effectiveReachFromRows([{ id: randomUUID(), scope_type: "YARD", yard_id: yard }], true);
  let observed: typeof scope | undefined;
  const repository = { list: async (query: { scope: typeof scope }) => { observed = query.scope; return { items: [], total: 0 }; } };
  const reader = { listByUserForTenant: async () => [], readEffectiveReachForTenant: async () => scope };
  const { PresentationService } = await import("../src/modules/impound/impound.presentation.service.js");
  await new PresentationService(repository as never, undefined, undefined, reader).list(user, {});
  assert.equal(observed?.organizationWide, false);
  assert.equal(observed?.yardIds.has(yard), true);
  assert.equal(observed?.yardIds.has(other), false);
});
