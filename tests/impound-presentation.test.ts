import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { createMemoryNotificationService, getMemoryNotificationRepositoryForTests, resetNotificationRuntimeForTests } from "../src/modules/impound/impound.notifications.service.js";
import { createMemoryPresentationService, getMemoryPresentationRepositoryForTests, resetPresentationRuntimeForTests } from "../src/modules/impound/impound.presentation.service.js";
import { PresentationError, type PresentationActorContext } from "../src/modules/impound/impound.presentation.types.js";
import { createMemoryImpoundDocumentService, getMemoryImpoundDocumentRepositoryForTests, resetImpoundDocumentRuntimeForTests } from "../src/modules/impound/impound.document.service.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";

function actor(tenantId = randomUUID()): PresentationActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:transition", "release:process"] };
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
  const completed = await service.complete(user, row.id, created.id, new Date("2026-12-09T09:00:00.000Z"));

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
  const voided = await service.void(owner, row.id, created.id, { reason: "Obrigação registrada em duplicidade" }, new Date("2026-12-02T10:00:00.000Z"));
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
  await scene.notification.issue(scene.notifier, notified.row.id, due.id, { channel: "IN_PERSON", issued_at: "2026-12-03T12:00:00.000Z" });
  await scene.service.complete(scene.user, notified.row.id, notified.presentation.id, new Date("2026-12-06T09:00:00.000Z"));
  await scene.service.complete(scene.user, quiet.row.id, quiet.presentation.id, new Date("2026-12-06T10:00:00.000Z"));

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
    await scene.notification.issue(scene.notifier, target.row.id, due.id, { channel: "IN_PERSON", issued_at: "2026-12-03T12:00:00.000Z" });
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
