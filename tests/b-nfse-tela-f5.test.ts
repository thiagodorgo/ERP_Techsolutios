// B-NFSE-TELA · F5 (memória) — o filtro `archived` da lista global de documentos fiscais (GET /fiscal/documents).
// T-51 (CA-51): nota arquivada sai dos itens, da contagem e do resumo; com `archived=true` só ela aparece; o pátio fora
// do recorte continua fora nos dois modos; valor inválido de `archived` dá 422 `list_query_invalid`.
// Vermelho-controle: na ref (sem o filtro), a arquivada soma no total.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const { createMemoryFiscalDocumentService, getMemoryFiscalDocumentRepositoryForTests, resetFiscalDocumentRuntimeForTests } = await import("../src/modules/fiscal/fiscal-document.service.js");
const { resetFiscalRuntimeForTests } = await import("../src/modules/fiscal/fiscal.service.js");

function actor(tenantId: string) {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["fiscal_documents:read"] };
}

function seedDoc(tenantId: string, fields: { yardId: string; status: string; totalAmount: string; archivedAt?: Date | null; createdAt?: Date }) {
  return {
    id: randomUUID(),
    tenantId,
    processId: randomUUID(),
    chargeId: randomUUID(),
    yardId: fields.yardId,
    documentType: "NFSE",
    status: fields.status,
    number: null,
    totalAmount: fields.totalAmount,
    currency: "BRL",
    recipientRole: "OWNER",
    recipientSnapshot: { partyId: randomUUID(), displayName: "Tomador", documentType: "CPF", documentKey: "39053344705" },
    classificationId: randomUUID(),
    taxRuleId: randomUUID(),
    issuerSettingId: randomUUID(),
    serviceSnapshot: { serviceCode: "06.04", description: "Estadia" },
    actorId: randomUUID(),
    clientActionId: `ca-${randomUUID()}`,
    payloadDigest: "digest",
    dispatchState: "DONE",
    externalId: null,
    issuedAt: null,
    archivedAt: fields.archivedAt ?? null,
    createdAt: fields.createdAt ?? new Date(),
    updatedAt: new Date(),
  };
}

test("T-51 memória: arquivada fica fora dos itens, da contagem e do resumo; archived=true mostra só ela (M51)", async () => {
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const repo = getMemoryFiscalDocumentRepositoryForTests();
  const now = Date.now();
  repo.seedDocumentForTests(seedDoc(tenantId, { yardId, status: "REJECTED", totalAmount: "40.00", createdAt: new Date(now - 1000) }) as never);
  repo.seedDocumentForTests(seedDoc(tenantId, { yardId, status: "REJECTED", totalAmount: "7.00", archivedAt: new Date(now - 500), createdAt: new Date(now - 2000) }) as never);
  repo.seedDocumentForTests(seedDoc(tenantId, { yardId, status: "CONFIRMED", totalAmount: "250.00", createdAt: new Date(now - 3000) }) as never);
  const service = createMemoryFiscalDocumentService();
  const who = actor(tenantId);

  const normal = await service.listFiscalDocuments(who, {});
  assert.equal(normal.pagination.totalItems, 2, "a arquivada não conta na paginação");
  assert.equal(normal.items.length, 2, "nem aparece nos itens");
  assert.equal(normal.summary.total, 2, "nem no total do resumo");
  assert.equal(normal.summary.byStatus.REJECTED, 1, "nem na contagem por situação");
  assert.equal(normal.summary.totalAmount, "290.00", "nem na soma");

  const archived = await service.listFiscalDocuments(who, { archived: "true" });
  assert.equal(archived.pagination.totalItems, 1, "com archived=true só a arquivada");
  assert.equal(archived.items[0]!.totalAmount, "7.00");
  assert.equal(archived.summary.total, 1, "o resumo acompanha");
  assert.equal(archived.summary.byStatus.CONFIRMED, 0);
  assert.equal(archived.summary.totalAmount, "7.00");

  for (const bad of ["false", "1", "sim", "TRUE"]) {
    await assert.rejects(service.listFiscalDocuments(who, { archived: bad }), (error: { reason?: string; statusCode?: number }) => error.reason === "list_query_invalid" && error.statusCode === 422, `archived=${bad}`);
  }
});

test("T-51 memória: o pátio fora do recorte continua fora nos dois modos", async () => {
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  const tenantId = randomUUID();
  const yardA = randomUUID();
  const yardB = randomUUID();
  const repo = getMemoryFiscalDocumentRepositoryForTests();
  repo.seedDocumentForTests(seedDoc(tenantId, { yardId: yardA, status: "REJECTED", totalAmount: "5.00", archivedAt: new Date() }) as never);
  repo.seedDocumentForTests(seedDoc(tenantId, { yardId: yardB, status: "REJECTED", totalAmount: "9.00", archivedAt: new Date() }) as never);
  repo.seedDocumentForTests(seedDoc(tenantId, { yardId: yardB, status: "CONFIRMED", totalAmount: "11.00" }) as never);
  const service = createMemoryFiscalDocumentService();
  const who = actor(tenantId);

  const onlyA = await service.listFiscalDocuments(who, { archived: "true", yardId: yardA });
  assert.equal(onlyA.pagination.totalItems, 1);
  assert.equal(onlyA.items[0]!.yardId, yardA);
  const live = await service.listFiscalDocuments(who, { yardId: yardA });
  assert.equal(live.pagination.totalItems, 0, "a arquivada do pátio A não volta no modo normal");
});
