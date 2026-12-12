import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { FiscalService } from "../src/modules/fiscal/fiscal.service.js";
import type { TenantFiscalSetting } from "../src/modules/fiscal/fiscal.types.js";
import { ClosedNfseIssuer, NfseDispatchClosedError } from "../src/modules/fiscal/nfse-issuer.port.js";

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
