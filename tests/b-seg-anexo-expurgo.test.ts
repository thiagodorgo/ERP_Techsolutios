import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { PNG_BYTES } from "./helpers/upload-fixtures.js";

test("CA-05: indisponibilidade do arquivo ou da finalização mantém a exclusão pendente até a próxima passada", async (t) => {
  const [{ InMemoryAttachmentRepository }, { sweepPendingAttachmentPurges }, { LocalChecklistStorageProvider }] = await Promise.all([
    import("../src/modules/attachments/attachment.repository.js"),
    import("../src/modules/attachments/attachment-purge.jobs.js"),
    import("../src/modules/checklists/storage/local-checklist-storage.provider.js"),
  ]);
  const repository = new InMemoryAttachmentRepository();
  const tenantId = randomUUID();
  const active = await repository.createAttachment({
    tenantId, entityType: "maintenance_order", entityId: randomUUID(),
    fileUrl: "internal://fixture", storageProvider: "local", storageKey: randomUUID(), sizeBytes: PNG_BYTES.length,
  });
  assert.ok(active);
  let present = true;
  let storageUnavailable = true;
  const deleteObject = t.mock.method(LocalChecklistStorageProvider.prototype, "deleteObject", async () => {
    if (storageUnavailable) throw new Error("Armazenamento de teste indisponível.");
    present = false;
  });
  const marked = await repository.requestPurge(tenantId, active.id);
  assert.ok(marked?.purgeRequestedAt);
  assert.equal(await repository.findById(tenantId, active.id), undefined);

  await sweepPendingAttachmentPurges(tenantId, repository);
  assert.equal(present, true);
  assert.deepEqual((await repository.listPendingPurges(tenantId, 10)).map((row) => row.id), [active.id]);

  storageUnavailable = false;
  const failedCommit = t.mock.method(repository, "finalizePurgeAfterObjectRemoval", async () => {
    throw new Error("Confirmação de teste indisponível.");
  });
  await sweepPendingAttachmentPurges(tenantId, repository);
  assert.equal(present, false);
  assert.deepEqual((await repository.listPendingPurges(tenantId, 10)).map((row) => row.id), [active.id]);

  failedCommit.mock.restore();
  await sweepPendingAttachmentPurges(tenantId, repository);
  assert.deepEqual(await repository.listPendingPurges(tenantId, 10), []);
  assert.equal(deleteObject.mock.callCount(), 3);
});

test("CA-05: em produção, sem varredor saudável, o serviço responde 503 antes da marca", async () => {
  const [{ env }, { AttachmentService }, { InMemoryAttachmentRepository }] = await Promise.all([
    import("../src/config/env.js"),
    import("../src/modules/attachments/attachment.service.js"),
    import("../src/modules/attachments/attachment.repository.js"),
  ]);
  const repository = new InMemoryAttachmentRepository();
  const tenantId = randomUUID();
  const entityId = randomUUID();
  const active = await repository.createAttachment({
    tenantId, entityType: "maintenance_order", entityId, fileUrl: "internal://fixture",
  });
  assert.ok(active);
  const service = new AttachmentService(repository, {
    entityTypes: () => ["maintenance_order"],
    descriptorFor: () => ({
      permRead: "maintenance_orders:read",
      permCreate: "maintenance_orders:create",
      permUpdate: "maintenance_orders:update",
      get: async () => ({ id: entityId }),
    }),
  });
  const previous = env.NODE_ENV;
  try {
    env.NODE_ENV = "production";
    await assert.rejects(service.deleteAttachment({
      tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["maintenance_orders:update"],
    }, active.id), { statusCode: 503, reason: "attachment_purge_unavailable" });
    assert.deepEqual(await repository.listPendingPurges(tenantId, 10), []);
    assert.equal((await repository.findById(tenantId, active.id))?.id, active.id);
  } finally {
    env.NODE_ENV = previous;
  }
});

test("R4: o varredor não remove nem finaliza arquivo de nota manual", async (t) => {
  const [{ sweepPendingAttachmentPurges }, { LocalChecklistStorageProvider }] = await Promise.all([
    import("../src/modules/attachments/attachment-purge.jobs.js"),
    import("../src/modules/checklists/storage/local-checklist-storage.provider.js"),
  ]);
  const deleteObject = t.mock.method(LocalChecklistStorageProvider.prototype, "deleteObject", async () => {});
  const finalize = t.mock.fn(async () => {});
  const fiscal = {
    id: randomUUID(), entityType: "fiscal_manual_document", storageKey: randomUUID(),
    storageProvider: "local", purgeRequestedAt: new Date(),
  };
  await sweepPendingAttachmentPurges(randomUUID(), {
    listPendingPurges: async () => [fiscal],
    finalizePurgeAfterObjectRemoval: finalize,
  });
  assert.equal(deleteObject.mock.callCount(), 0);
  assert.equal(finalize.mock.callCount(), 0);
});

test("R4: o DELETE de nota manual é recusado antes de pedir expurgo", async (t) => {
  const [{ AttachmentService }, { InMemoryAttachmentRepository }] = await Promise.all([
    import("../src/modules/attachments/attachment.service.js"),
    import("../src/modules/attachments/attachment.repository.js"),
  ]);
  const repository = new InMemoryAttachmentRepository();
  const tenantId = randomUUID();
  const entityId = randomUUID();
  const id = randomUUID();
  const retained = {
    id, tenantId, entityId, entityType: "fiscal_manual_document",
    fileUrl: "internal://fixture", status: "stored", metadata: {}, uploadedAt: new Date(), createdAt: new Date(),
  } as const;
  t.mock.method(repository, "findById", async () => retained);
  const requestPurge = t.mock.method(repository, "requestPurge", async () => retained);
  const service = new AttachmentService(repository, {
    entityTypes: () => ["fiscal_manual_document"],
    descriptorFor: () => ({
      permRead: "fiscal_documents:read",
      permCreate: "fiscal_documents:issue",
      permUpdate: "fiscal_documents:issue",
      get: async () => ({ id: entityId }),
    }),
  });
  await assert.rejects(service.deleteAttachment({
    tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["fiscal_documents:issue"],
  }, id), { statusCode: 409, reason: "attachment_retained_by_manual_document" });
  assert.equal(requestPurge.mock.callCount(), 0);
});
