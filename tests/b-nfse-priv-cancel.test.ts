import assert from "node:assert/strict";
import test from "node:test";
import { fiscalCancelCompletion } from "../src/modules/fiscal/fiscal-document-action.repository.js";
import { resolveStalledNfseCancel } from "../src/modules/fiscal/fiscal-cancel.jobs.js";
import type { FiscalDocument } from "../src/modules/fiscal/fiscal-document.types.js";
import { ClosedNfseIssuer } from "../src/modules/fiscal/nfse-issuer.port.js";
import { createPrivateNfseRuntime } from "../src/modules/fiscal/providers/private/private-nfse.runtime.js";
import type { PrivateNfseBinding } from "../src/modules/fiscal/providers/private/private-nfse.contract.js";

test("T-P-05 protocolo privado é preservado sem declarar nota cancelada", () => {
  const result = fiscalCancelCompletion("PLUGNOTAS", null, { tenantId: "org-test", actionId: "action-test", generation: 1, outcome: "accepted", providerEventId: "protocol-test", now: new Date() });
  assert.equal(result.acceptedStatus, "CANCELLING"); assert.equal(result.providerEventId, "protocol-test");
});
test("T-N-04 recuperação de cancelamento consulta o alvo na empresa original", async () => {
  const selection: PrivateNfseBinding = { tenantId: "org-test", issuerSettingId: "setting-test", providerCode: "NFEIO", environment: "sandbox", contractVersion: "nfeio-v1", credentialSecretRef: "secret://test", emitterId: "company-test", active: true, route: "municipal" };
  const paths: string[] = [];
  const issuer = createPrivateNfseRuntime({ enabled: true, national: new ClosedNfseIssuer(), credentialsAvailable: async () => true, readSecret: async () => "synthetic-secret", transport: async request => { paths.push(request.path); return { status: 200, body: { flowStatus: "Cancelled" } }; } });
  const document = { id: "document-test", tenantId: "org-test", issuerSettingId: "setting-test", providerCode: "NFEIO", providerContractVersion: "nfeio-v1", externalId: "invoice-test", status: "CONFIRMED" } as FiscalDocument;
  const context = { tenantId: "org-test", issuerSettingId: "setting-test", document: "00000000000191", municipalityCode: "3550308", credentialSecretRef: "secret://test", providerSelection: selection };
  const actions = { claimNextStalledCancel: async () => ({ document, action: { id: "action-test", generation: 1, stableKey: "nfse-cancel-document-test" } }), completeAction: async () => ({ ...document, cancelDispatchState: "DONE" }) };
  await resolveStalledNfseCancel("org-test", { issuer, actions: actions as never, fiscal: { resolveDocumentIssuer: async () => context } as never });
  assert.deepEqual(paths, ["/v1/companies/company-test/serviceinvoices/invoice-test"]);
});
