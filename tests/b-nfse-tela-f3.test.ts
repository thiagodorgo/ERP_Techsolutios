// B-NFSE-TELA · F3 (memória) — o painel "Notas fiscais de serviço" da ficha do processo lê GET /fiscal/documents?processId=…
// O processo entra no UNIVERSO da lista (itens, contagem E resumo), sob o MESMO escopo de pátio da lista global (CA-01):
// processo de pátio fora do escopo devolve zero item e resumo zerado; status e pátio continuam lentes só da lista.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const {
  FiscalDocumentService,
  getMemoryFiscalDocumentRepositoryForTests,
  resetFiscalDocumentRuntimeForTests,
} = await import("../src/modules/fiscal/fiscal-document.service.js");
const { createMemoryFiscalService, resetFiscalRuntimeForTests } = await import("../src/modules/fiscal/fiscal.service.js");
const { getMemoryProcessPartyRoleRepositoryForTests } = await import("../src/modules/parties/process-party.service.js");
const { resolveUserAccessScope } = await import("../src/modules/core-saas/access-scope/user-access-scope.js");

function doc(tenantId: string, processId: string, yardId: string, status: string, totalAmount: string) {
  const now = new Date();
  return {
    id: randomUUID(), tenantId, processId, chargeId: randomUUID(), yardId, documentType: "NFSE", status,
    number: null, accessKey: null, totalAmount, currency: "BRL", recipientRole: "OWNER",
    recipientSnapshot: { partyId: randomUUID(), displayName: "Tomador", documentType: "CPF", documentKey: "39053344705" },
    classificationId: randomUUID(), taxRuleId: randomUUID(), issuerSettingId: randomUUID(), serviceSnapshot: {},
    actorId: randomUUID(), clientActionId: `ca-${randomUUID()}`, payloadDigest: "d", dispatchState: "DONE",
    externalId: null, issuedAt: null, failureCode: null, createdAt: now, updatedAt: now,
  };
}

function service(yardIds: readonly string[]) {
  return new FiscalDocumentService(
    getMemoryFiscalDocumentRepositoryForTests(),
    createMemoryFiscalService(),
    getMemoryProcessPartyRoleRepositoryForTests(),
    {
      async assertAccess() {},
      async resolveAccessScope() {
        return resolveUserAccessScope(yardIds.map((yardId) => ({ type: "YARD", resourceId: yardId })) as never);
      },
    } as never,
  );
}

test("[CA-01] F3: processId restringe itens e resumo ao processo, sob o mesmo escopo de pátio", async () => {
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  const repo = getMemoryFiscalDocumentRepositoryForTests();
  const tenantId = randomUUID();
  const yardA = randomUUID();
  const yardB = randomUUID();
  const processA = randomUUID();
  const processOther = randomUUID();
  const processB = randomUUID();
  repo.seedDocumentForTests(doc(tenantId, processA, yardA, "CONFIRMED", "150.00") as never);
  repo.seedDocumentForTests(doc(tenantId, processA, yardA, "REJECTED", "10.00") as never);
  repo.seedDocumentForTests(doc(tenantId, processOther, yardA, "DRAFT", "7.00") as never);
  repo.seedDocumentForTests(doc(tenantId, processB, yardB, "CONFIRMED", "20.00") as never);
  const actor = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["fiscal_documents:read"] };

  const own = await service([yardA]).listFiscalDocuments(actor, { processId: processA });
  assert.equal(own.pagination.totalItems, 2);
  assert.ok(own.items.every((item) => item.processId === processA));
  assert.equal(own.summary.total, 2, "resumo só do processo, não do pátio inteiro");
  assert.equal(own.summary.totalAmount, "160.00");
  assert.equal(own.summary.byStatus.DRAFT, 0, "a nota do outro processo do mesmo pátio fica fora");

  const lens = await service([yardA]).listFiscalDocuments(actor, { processId: processA, status: "CONFIRMED" });
  assert.equal(lens.pagination.totalItems, 1, "status segue lente da lista");
  assert.equal(lens.summary.total, 2, "e não estreita o resumo");

  const outOfScope = await service([yardA]).listFiscalDocuments(actor, { processId: processB });
  assert.equal(outOfScope.pagination.totalItems, 0, "processo de pátio fora do escopo não vaza");
  assert.equal(outOfScope.summary.total, 0);
  assert.equal(outOfScope.summary.totalAmount, "0.00");

  await assert.rejects(service([yardA]).listFiscalDocuments(actor, { processId: "x" }), (error: { reason?: string }) => error.reason === "list_query_invalid");
});
