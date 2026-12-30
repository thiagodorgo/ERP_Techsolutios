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

test("CA-07: a liberação oferece o documento disponível e omite o que aguarda remoção", async () => {
  const { PrismaReleaseRepository } = await import("../src/modules/release/release-prisma.repository.js");
  const processId = randomUUID();
  const tenantId = randomUUID();
  const active = { id: randomUUID(), metadata: { documentType: "crlv" }, uploaded_at: new Date(), uploaded_by: null };
  const pending = { ...active, id: randomUUID(), purge_requested_at: new Date() };
  const repository = new PrismaReleaseRepository({
    attachment: {
      findMany: async ({ where }: { where: { purge_requested_at?: null } }) =>
        where.purge_requested_at === null ? [active] : [active, pending],
    },
    legacyBilledPeriodCheck: { findFirst: async () => null },
  } as never);
  const result = await repository.readApproval({ tenantId, processId, userId: randomUUID(), documentType: "crlv" });
  assert.deepEqual(result.documents.map((document) => document.id), [active.id]);
});

test("CA-07: a apresentação aceita o comprovante ativo e recusa o que aguarda remoção", async () => {
  const { requireStoredPresentationProofTx, PRESENTATION_PROOF_ENTITY } = await import("../src/modules/impound/impound.presentation-proof.js");
  const tenantId = randomUUID();
  const stable = randomUUID();
  const pending = randomUUID();
  const target = { entityType: PRESENTATION_PROOF_ENTITY, entityId: randomUUID() } as const;
  const transaction = {
    $queryRaw: async (parts: TemplateStringsArray, _tenant: string, id: string) =>
      id === pending && parts.join("").includes("purge_requested_at IS NULL") ? [] : [{ id }],
  } as never;
  await requireStoredPresentationProofTx(transaction, tenantId, stable, target);
  await assert.rejects(() => requireStoredPresentationProofTx(transaction, tenantId, pending, target), { statusCode: 400, reason: "invalid_presentation_proof" });
});

test("comprovante do caixa marcado para remoção não serve à solicitação nem à revisão", async () => {
  const previousUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL ??= "postgresql://fixture:fixture@127.0.0.1:1/fixture";
  const { PrismaCashOutPaymentUow } = await import("../src/modules/financial-cash-sessions/financial-cash-session-prisma.repository.js")
    .finally(() => {
      if (previousUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousUrl;
    });
  const tenantId = randomUUID();
  const sessionId = randomUUID();
  const userId = randomUUID();
  const ready = randomUUID();
  const pending = randomUUID();
  const requestId = randomUUID();
  const transaction = {
    $executeRaw: async () => 1,
    $queryRaw: async (parts: TemplateStringsArray, _tenant: string, id: string) =>
      id === pending && parts.join("").includes("purge_requested_at IS NULL") ? [] : [{ id }],
    cashOutRequest: { findFirst: async ({ where }: { where: { id?: string } }) => where.id === requestId ? { id: requestId } : null },
  };
  const unit = new PrismaCashOutPaymentUow({
    $transaction: async (work: (tx: typeof transaction) => Promise<unknown>) => work(transaction),
  } as never);
  await unit.run(tenantId, async (cash) => {
    assert.equal(await cash.receiptAvailable(tenantId, sessionId, userId, ready), true);
    assert.equal(await cash.receiptForReview(tenantId, sessionId, userId, ready, requestId), true);
    assert.equal(await cash.receiptAvailable(tenantId, sessionId, userId, pending), false);
    assert.equal(await cash.receiptForReview(tenantId, sessionId, userId, pending, requestId), false);
  });
});
