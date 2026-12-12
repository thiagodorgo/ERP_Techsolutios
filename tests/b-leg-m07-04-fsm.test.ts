import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { FiscalDocumentService } from "../src/modules/fiscal/fiscal-document.service.js";
import type { FiscalDocument } from "../src/modules/fiscal/fiscal-document.types.js";

test("T-01 refresh — mapa completo do emissor", async () => {
  for (const [providerStatus, expectedStatus] of [
    ["PROCESSANDO", "PROCESSING"],
    ["CONCLUIDO", "CONFIRMED"],
    ["REJEITADO", "REJECTED"],
    ["CANCELADO", "CANCELLED"],
    ["INDEFINIDO", "UNKNOWN"],
  ] as const) {
    const tenantId = randomUUID();
    const documentId = randomUUID();
    const yardId = randomUUID();
    let document = { id: documentId, tenantId, yardId, status: "PROCESSING", externalId: "ext-1", dispatchState: "DONE" } as FiscalDocument;
    let writes = 0;
    const service = new FiscalDocumentService(
      {
        findById: async () => document,
        applyTransition: async (_tenantId: string, _documentId: string, next: FiscalDocument) => {
          writes++;
          document = next;
          return next;
        },
      } as never,
      {} as never,
      {} as never,
      { assertAccess: async () => {} },
      {
        issue: async () => ({ kind: "unknown" }),
        lookup: async () => ({ found: true, externalId: "ext-1", status: providerStatus, number: "42", accessKey: "key-42", rejectionMessage: "motivo do emissor" }),
      } as never,
    );
    const result = await service.refresh({ tenantId, userId: randomUUID(), roles: [], permissions: [] }, documentId);
    assert.equal(result.status, expectedStatus, providerStatus);
    assert.equal(writes, providerStatus === "PROCESSANDO" ? 0 : 1, providerStatus);
    if (providerStatus === "CONCLUIDO") {
      assert.equal(result.number, "42");
      assert.equal(result.accessKey, "key-42");
      assert.ok(result.confirmedAt);
    }
    if (providerStatus === "REJEITADO") assert.equal(result.rejectionMessage, "motivo do emissor");
    if (providerStatus === "INDEFINIDO") assert.equal(result.failureCode, "INDEFINIDO");
  }
});

test("T-02 refresh — CANCELLING resolve sem perder nota válida", async () => {
  for (const [providerStatus, expectedStatus] of [
    ["PROCESSANDO", "CANCELLING"],
    ["CONCLUIDO", "CANCELLED"],
    ["CANCELADO", "CANCELLED"],
    ["RECUSADO", "CONFIRMED"],
  ] as const) {
    const tenantId = randomUUID();
    const documentId = randomUUID();
    let document = {
      id: documentId, tenantId, yardId: randomUUID(), status: "CANCELLING", externalId: "ext-2", dispatchState: "DONE", number: "42", accessKey: "key-42",
    } as FiscalDocument;
    let writes = 0;
    const service = new FiscalDocumentService(
      {
        findById: async () => document,
        applyTransition: async (_tenantId: string, _documentId: string, next: FiscalDocument) => {
          writes++;
          document = next;
          return next;
        },
      } as never,
      {} as never,
      {} as never,
      { assertAccess: async () => {} },
      { issue: async () => ({ kind: "unknown" }), lookup: async () => ({ found: true, status: providerStatus }) } as never,
    );
    const result = await service.refresh({ tenantId, userId: randomUUID(), roles: [], permissions: [] }, documentId);
    assert.equal(result.status, expectedStatus, providerStatus);
    assert.equal(result.number, "42");
    assert.equal(result.accessKey, "key-42");
    assert.equal(writes, providerStatus === "PROCESSANDO" ? 0 : 1);
    if (expectedStatus === "CANCELLED") assert.ok(result.cancelledAt);
    if (providerStatus === "RECUSADO") assert.equal(result.failureCode, "RECUSADO");
  }
});
