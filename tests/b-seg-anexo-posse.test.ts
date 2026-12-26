import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { AttachmentService } from "../src/modules/attachments/attachment.service.js";
import { InMemoryAttachmentRepository } from "../src/modules/attachments/attachment.repository.js";
import type { UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { ReceivedDocumentService } from "../src/modules/impound/impound.received-document.service.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";

test("T-ANX-01 sem chave e fora do alcance download e DELETE dão o 404 do anexo ausente", async () => {
  const tenantId = randomUUID(), entityId = randomUUID();
  const repository = new InMemoryAttachmentRepository();
  const item = await repository.createAttachment({ tenantId, entityType: "maintenance_order", entityId, fileUrl: "internal://fixture", fileName: "a.txt", contentType: "text/plain", sizeBytes: 1, uploadedBy: randomUUID(), createdBy: randomUUID(), status: "pending_review" });
  assert.ok(item);
  const descriptor = { permRead: "maintenance_orders:read", permUpdate: "maintenance_orders:update", get: async () => undefined };
  const service = new AttachmentService(repository, { descriptorFor: () => descriptor, entityTypes: () => ["maintenance_order"] } as never);
  const actors = [[], ["maintenance_orders:read", "maintenance_orders:update"]].map((permissions) => ({ tenantId, userId: randomUUID(), roles: [], permissions } as never));
  const errorOf = async (fn: () => Promise<unknown>) => { try { await fn(); assert.fail("esperava erro"); } catch (error) { const e = error as { statusCode: number; code: string; reason: string; message: string }; return { statusCode: e.statusCode, code: e.code, reason: e.reason, message: e.message }; } };
  for (const actor of actors) {
    for (const call of [(id: string) => service.getAttachmentDownload(actor, id), (id: string) => service.deleteAttachment(actor, id)]) {
      const absent = await errorOf(() => call(randomUUID()));
      assert.deepEqual(await errorOf(() => call(item.id)), absent);
      assert.equal(absent.reason, "attachment_not_found");
    }
  }
  assert.ok(await repository.findById(tenantId, item.id));
});

test("T-ANX-02 ao alcance sem chave continua 403", async () => {
  const tenantId = randomUUID(), entityId = randomUUID();
  const repository = new InMemoryAttachmentRepository();
  const item = await repository.createAttachment({ tenantId, entityType: "maintenance_order", entityId, fileUrl: "internal://fixture", fileName: "a.txt", contentType: "text/plain", sizeBytes: 1, uploadedBy: randomUUID(), createdBy: randomUUID(), status: "pending_review" });
  assert.ok(item);
  const descriptor = { permRead: "maintenance_orders:read", permUpdate: "maintenance_orders:update", get: async () => ({ id: entityId }) };
  const service = new AttachmentService(repository, { descriptorFor: () => descriptor, entityTypes: () => ["maintenance_order"] } as never);
  const actor = { tenantId, userId: randomUUID(), roles: [], permissions: [] } as never;
  for (const call of [() => service.getAttachmentDownload(actor, item.id), () => service.deleteAttachment(actor, item.id)]) {
    await assert.rejects(call, (e: { statusCode: number; reason: string }) => e.statusCode === 403 && e.reason === "forbidden");
  }
  assert.ok(await repository.findById(tenantId, item.id));
  const authorized = { tenantId, userId: randomUUID(), roles: [], permissions: ["maintenance_orders:read", "maintenance_orders:update"] } as never;
  await assert.rejects(() => service.getAttachmentDownload(authorized, item.id), (e: { statusCode: number; reason: string }) => e.statusCode === 409 && e.reason === "attachment_not_ready");
  const removed = await service.deleteAttachment(authorized, item.id);
  assert.ok(removed.deletedAt);
  assert.equal(await repository.findById(tenantId, item.id), undefined);
});

test("T-ANX-03 listar e criar por entidade seguem com entity_not_found", async () => {
  const tenantId = randomUUID(), entityId = randomUUID();
  const repository = new InMemoryAttachmentRepository();
  const descriptor = { permRead: "maintenance_orders:read", permCreate: "maintenance_orders:create", get: async () => undefined };
  const service = new AttachmentService(repository, { descriptorFor: () => descriptor, entityTypes: () => ["maintenance_order"] } as never);
  const actor = { tenantId, userId: randomUUID(), roles: [], permissions: ["maintenance_orders:read", "maintenance_orders:create"] } as never;
  for (const call of [() => service.listAttachments(actor, "maintenance_order", entityId), () => service.createUploadedAttachment(actor, "maintenance_order", entityId, {} as never)]) {
    await assert.rejects(call, (e: { statusCode: number; reason: string }) => e.statusCode === 404 && e.reason === "entity_not_found");
  }
});

test("erros de leitura de alcance propagam e não autorizam o acesso", async () => {
  const tenantId = randomUUID(), entityId = randomUUID();
  const repository = new InMemoryAttachmentRepository();
  const item = await repository.createAttachment({ tenantId, entityType: "maintenance_order", entityId, fileUrl: "internal://fixture", status: "pending_review" });
  assert.ok(item);
  const failure = new Error("alcance indisponível");
  const descriptor = { permRead: "maintenance_orders:read", permUpdate: "maintenance_orders:update", get: async () => { throw failure; } };
  const service = new AttachmentService(repository, { descriptorFor: () => descriptor, entityTypes: () => ["maintenance_order"] } as never);
  const actor = { tenantId, userId: randomUUID(), roles: [], permissions: [] } as never;
  await assert.rejects(() => service.getAttachmentDownload(actor, item.id), (error: unknown) => error === failure);
  await assert.rejects(() => service.deleteAttachment(actor, item.id), (error: unknown) => error === failure);
  assert.ok(await repository.findById(tenantId, item.id));
});

test("anexo de outra organização retorna o mesmo 404 do id ausente", async () => {
  const tenantId = randomUUID(), otherTenant = randomUUID(), entityId = randomUUID();
  const repository = new InMemoryAttachmentRepository();
  const item = await repository.createAttachment({ tenantId: otherTenant, entityType: "maintenance_order", entityId, fileUrl: "internal://fixture", status: "pending_review" });
  assert.ok(item);
  const descriptor = { permRead: "maintenance_orders:read", permUpdate: "maintenance_orders:update", get: async () => ({ id: entityId }) };
  const service = new AttachmentService(repository, { descriptorFor: () => descriptor, entityTypes: () => ["maintenance_order"] } as never);
  const actor = { tenantId, userId: randomUUID(), roles: [], permissions: [] } as never;
  for (const call of [() => service.getAttachmentDownload(actor, item.id), () => service.deleteAttachment(actor, item.id)]) {
    await assert.rejects(call, (e: { statusCode: number; reason: string }) => e.statusCode === 404 && e.reason === "attachment_not_found");
  }
  assert.ok(await repository.findById(otherTenant, item.id));
});

// ── A2 corte 1 · CA-09 — o ofício recebido segue o pátio do processo (segrecorte:F11) ──────────────────
// `ReceivedDocumentService.get` recorta pelo portão do processo (requireProcess, o portão da F06): o ofício
// de processo fora do alcance dá exatamente o 404 do ofício ausente, e sem leitor de escopo falha fechada
// com 503 antes do portão. O vermelho-controle é a mutação M-ANX-09 (remover a chamada do recorte).

const yardA = randomUUID();
const yardB = randomUUID();

const errorShape = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (error) {
    const e = error as { statusCode?: number; code?: string; reason?: string; message?: string };
    return { statusCode: e.statusCode, code: e.code, reason: e.reason, message: e.message };
  }
  return assert.fail("esperava um erro");
};

function receivedDocumentFixture() {
  const tenantId = randomUUID();
  const processInScope = randomUUID();
  const processOutside = randomUUID();
  const docInScope = randomUUID();
  const docOutside = randomUUID();
  const calls: string[] = [];
  const receivedDocument = (id: string, processId: string) => ({ id, tenantId, processId, receivedOn: "2026-11-02", description: "Ofício", createdAt: new Date() });
  const documents = new Map([
    [docInScope, receivedDocument(docInScope, processInScope)],
    [docOutside, receivedDocument(docOutside, processOutside)],
  ]);
  const processes = new Map([
    [processInScope, { id: processInScope, tenantId, yardId: yardA, profileId: randomUUID(), status: "ACTIVE_CUSTODY" }],
    [processOutside, { id: processOutside, tenantId, yardId: yardB, profileId: randomUUID(), status: "ACTIVE_CUSTODY" }],
  ]);
  const repository = {
    processExists: async (_tenantId: string, processId: string) => processes.has(processId),
    listForProcess: async () => [],
    findById: async (_tenantId: string, id: string) => { calls.push("findById"); return documents.get(id); },
    create: async () => assert.fail("create não esperado"),
    voidDocument: async () => assert.fail("voidDocument não esperado"),
  };
  const impound = {
    findProcessById: async (_tenantId: string, id: string) => { calls.push("findProcessById"); return processes.get(id); },
  };
  const yardReader: UserAccessScopeReader = { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: yardA }] };
  const actor = { tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["impound:read", "impound:notify"] } as never;
  const gate = new ImpoundService(impound as never, undefined, yardReader);
  const service = new ReceivedDocumentService(repository as never, undefined, yardReader, gate);
  return { actor, calls, docInScope, docOutside, repository, yardReader, gate, service };
}

test("T-ANX-04 · CA-09: ofício de processo de outro pátio dá o mesmo 404 do ofício ausente", async () => {
  const fixture = receivedDocumentFixture();
  const absent = await errorShape(() => fixture.service.get(fixture.actor, randomUUID()));
  assert.deepEqual(absent, { statusCode: 404, code: "RECEIVED_DOCUMENT_NOT_FOUND", reason: "received_document_not_found", message: "Received document was not found." });
  // Fora do alcance ≡ ausente: exatamente o mesmo corpo, sem oráculo de existência.
  assert.deepEqual(await errorShape(() => fixture.service.get(fixture.actor, fixture.docOutside)), absent);
  assert.deepEqual(fixture.calls, ["findById", "findById", "findProcessById"]);
});

test("T-ANX-05 · CA-09: ofício do próprio pátio segue resolvendo, e sem leitor de escopo é 503", async () => {
  const fixture = receivedDocumentFixture();
  const found = await fixture.service.get(fixture.actor, fixture.docInScope);
  assert.equal(found.id, fixture.docInScope);
  const unavailable = { statusCode: 503, code: "SCOPE_READER_UNAVAILABLE", reason: "scope_reader_unavailable", message: "Access scope reader is unavailable." };
  const services = [
    new ReceivedDocumentService(fixture.repository as never),
    new ReceivedDocumentService(fixture.repository as never, undefined, fixture.yardReader),
    new ReceivedDocumentService(fixture.repository as never, undefined, undefined, fixture.gate),
  ];
  for (const service of services) {
    assert.deepEqual(await errorShape(() => service.get(fixture.actor, fixture.docInScope)), unavailable);
  }
});

test("T-ANX-02 com as chaves baixa o arquivo e depois exclui", async () => {
  const tenantId = randomUUID(), entityId = randomUUID();
  const repository = new InMemoryAttachmentRepository();
  const descriptor = { permRead: "maintenance_orders:read", permCreate: "maintenance_orders:create", permUpdate: "maintenance_orders:update", get: async () => ({ id: entityId }) };
  const service = new AttachmentService(repository, { descriptorFor: () => descriptor, entityTypes: () => ["maintenance_order"] } as never);
  const actor = { tenantId, userId: randomUUID(), roles: [], permissions: ["maintenance_orders:read", "maintenance_orders:create", "maintenance_orders:update"] } as never;
  const { configureAttachmentScannerForTests, resetAttachmentScannerForTests } = await import("../src/modules/attachments/attachment.storage.js");
  const { FakeEvidenceScanner } = await import("../src/modules/evidence/evidence-storage.js");
  const { PNG_BYTES, uploadFile } = await import("./helpers/upload-fixtures.js");
  configureAttachmentScannerForTests(new FakeEvidenceScanner({ status: "clean" }));
  try {
    const item = await service.createUploadedAttachment(actor, "maintenance_order", entityId, { entityType: "maintenance_order", entityId, file: uploadFile(PNG_BYTES, "f.png", "image/png") });
    const download = await service.getAttachmentDownload(actor, item.id);
    const chunks: Buffer[] = [];
    if (Buffer.isBuffer(download.body)) chunks.push(download.body);
    else for await (const chunk of download.body) chunks.push(Buffer.from(chunk));
    assert.deepEqual(Buffer.concat(chunks), PNG_BYTES);
    const removed = await service.deleteAttachment(actor, item.id);
    assert.ok(removed.deletedAt);
    assert.equal(await repository.findById(tenantId, item.id), undefined);
  } finally {
    resetAttachmentScannerForTests();
  }
});
