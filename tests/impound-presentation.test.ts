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
