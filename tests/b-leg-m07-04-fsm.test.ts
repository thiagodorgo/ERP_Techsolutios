import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { FiscalService } from "../src/modules/fiscal/fiscal.service.js";
import type { TenantFiscalSetting } from "../src/modules/fiscal/fiscal.types.js";
import { ClosedNfseIssuer, NfseDispatchClosedError } from "../src/modules/fiscal/nfse-issuer.port.js";
import { FiscalDocumentService } from "../src/modules/fiscal/fiscal-document.service.js";
import type { FiscalDocument } from "../src/modules/fiscal/fiscal-document.types.js";
import type { NfseStatusResult } from "../src/modules/fiscal/nfse-issuer.port.js";

test("T-25 situação e cancel usam o emissor da nota", async () => {
  const tenantId = randomUUID();
  const originalId = randomUUID();
  const original = {
    id: originalId, tenantId, issuerDocument: "issuer-A", issuerMunicipalityCode: "3550308", credentialSecretRef: "opaque-A", status: "ACTIVE",
  } as TenantFiscalSetting;
  const current = {
    ...original, id: randomUUID(), issuerDocument: "issuer-B", credentialSecretRef: "opaque-B",
  };
  const service = new FiscalService({
    findIssuerSettingById: async (tenant: string, id: string) => tenant === tenantId && id === originalId ? original : undefined,
    list: async () => ({ issuerSettings: [current], serviceClassifications: [], taxRules: [] }),
  } as never);
  const context = await service.resolveDocumentIssuer(tenantId, originalId);
  assert.equal(context.issuerSettingId, originalId);
  assert.equal(context.document, "issuer-A");
  assert.equal(context.credentialSecretRef, "opaque-A");
  await assert.rejects(
    service.resolveDocumentIssuer(tenantId, randomUUID()),
    (error: unknown) => error !== null && typeof error === "object" && "reason" in error && error.reason === "document_issuer_unavailable",
  );
});

test("T-12 emissor fechado não executa consulta nem cancelamento", async () => {
  const issuer = new ClosedNfseIssuer();
  const context = { issuerSettingId: randomUUID(), document: "issuer-A", municipalityCode: "3550308", credentialSecretRef: "opaque-A" };
  await assert.rejects(issuer.queryStatus(context, { stableKey: "nfse-opaque" }), NfseDispatchClosedError);
  await assert.rejects(issuer.cancel({ issuer: context, target: { stableKey: "nfse-opaque" }, stableKey: "nfse-cancel-opaque", reason: "motivo" }), NfseDispatchClosedError);
  await assert.rejects(issuer.lookupCancel(context, "nfse-cancel-opaque"), NfseDispatchClosedError);
});

test("T-01 refresh — mapa completo do emissor", async () => {
  const cases: Array<[NfseStatusResult, string]> = [
    [{ kind: "processing" }, "PROCESSING"],
    [{ kind: "confirmed", number: "42", accessKey: "key-42" }, "CONFIRMED"],
    [{ kind: "rejected", message: "Recusa do emissor", code: "rejected" }, "REJECTED"],
    [{ kind: "cancelled" }, "CANCELLED"],
    [{ kind: "other", text: "texto desconhecido" }, "UNKNOWN"],
  ];
  for (const [provider, expected] of cases) {
    const tenantId = randomUUID();
    const documentId = randomUUID();
    const actor = { tenantId, userId: randomUUID(), roles: [], permissions: [] };
    let document = { id: documentId, tenantId, yardId: randomUUID(), issuerSettingId: randomUUID(), status: "PROCESSING", externalId: "external-1", dispatchState: "DONE", refreshGeneration: 0 } as FiscalDocument;
    let events = 0;
    const issuer = { issuerSettingId: document.issuerSettingId, document: "issuer-A", municipalityCode: "3550308", credentialSecretRef: "opaque-A" };
    const service = new FiscalDocumentService(
      {
        findById: async () => document,
        claimRefresh: async () => ({ ...document, refreshGeneration: 1 }),
        finishRefresh: async (_tenant: string, _id: string, _generation: number, next: FiscalDocument, event: unknown) => {
          document = next;
          if (event) events++;
          return next;
        },
        releaseRefresh: async () => {},
      } as never,
      { resolveDocumentIssuer: async () => issuer } as never,
      {} as never,
      { assertAccess: async () => {} },
      { issue: async () => ({ kind: "unknown" }), lookup: async () => ({ found: false }), queryStatus: async (context: unknown, target: unknown) => {
        assert.deepEqual(context, issuer);
        assert.deepEqual(target, { externalId: "external-1" });
        return provider;
      } } as never,
    );
    const result = await service.refresh(actor, documentId);
    assert.equal(result.status, expected, provider.kind);
    assert.equal(events, provider.kind === "processing" ? 0 : 1, provider.kind);
    if (provider.kind === "confirmed") {
      assert.equal(result.number, "42");
      assert.equal(result.accessKey, "key-42");
      assert.ok(result.confirmedAt);
    }
    if (provider.kind === "rejected") assert.equal(result.rejectionMessage, "Recusa do emissor");
    if (provider.kind === "other") assert.equal(result.failureCode, "texto desconhecido");
  }
});
