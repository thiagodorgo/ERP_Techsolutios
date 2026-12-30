import assert from "node:assert/strict";
import test from "node:test";
import { ClosedNfseIssuer } from "../src/modules/fiscal/nfse-issuer.port.js";
import { createPrivateNfseRuntime } from "../src/modules/fiscal/providers/private/private-nfse.runtime.js";
import type { PrivateNfseBinding } from "../src/modules/fiscal/providers/private/private-nfse.contract.js";

const selection: PrivateNfseBinding = { tenantId: "org-test", issuerSettingId: "setting-test", providerCode: "NFEIO", environment: "sandbox", contractVersion: "nfeio-v1", credentialSecretRef: "secret://test", emitterId: "company-test", route: "municipal", active: true };
function runtime(available: boolean, enabled = true) {
  let secrets = 0; let metadata = 0; const paths: string[] = [];
  const port = createPrivateNfseRuntime({ enabled, national: new ClosedNfseIssuer(),
    credentialsAvailable: async () => { metadata++; return available; },
    readSecret: async () => { secrets++; return "synthetic-test-secret"; },
    transport: async request => { paths.push(request.path); return { status: 200, body: { flowStatus: "Issued", number: "42" } }; } });
  return { port, paths, secrets: () => secrets, metadata: () => metadata };
}
test("T-OFF-01 runtime fechado não consulta nem o cofre de disponibilidade", async () => {
  const r = runtime(true, false);
  await assert.rejects(r.port.assertReady(selection), { code: "nfse_dispatch_closed" });
  assert.equal(r.metadata(), 0); assert.equal(r.secrets(), 0); assert.equal(r.paths.length, 0);
});
test("T-OFF-01 referência sem credencial recusa antes da reserva", async () => {
  const r = runtime(false);
  await assert.rejects(r.port.assertReady(selection), { code: "nfse_dispatch_closed" });
  assert.equal(r.metadata(), 1); assert.equal(r.secrets(), 0); assert.equal(r.paths.length, 0);
});
test("T-ORIG-07 runtime consulta a empresa congelada e não depende da seleção atual", async () => {
  const r = runtime(true);
  const context = { document: "00000000000191", municipalityCode: "3550308", credentialSecretRef: selection.credentialSecretRef, issuerSettingId: selection.issuerSettingId, tenantId: selection.tenantId, providerSelection: selection };
  const result = await r.port.queryStatus(context, { externalId: "invoice-test" });
  assert.deepEqual(result, { kind: "confirmed", number: "42" });
  assert.equal(r.paths[0], "/v1/companies/company-test/serviceinvoices/invoice-test");
  await assert.rejects(r.port.queryStatus({ ...context, tenantId: "other-org" }, { externalId: "invoice-test" }), { code: "nfse_dispatch_closed" });
  assert.equal(r.paths.length, 1);
});

test("T-PORT-01 runtime expõe capacidades sem abrir o cofre", () => {
  const r = runtime(true);
  assert.equal(typeof r.port.capabilities, "function");
  assert.equal(r.port.capabilities(selection).xml, true);
  assert.equal(runtime(true, false).port.capabilities(selection).xml, false);
  assert.equal(r.metadata(), 0); assert.equal(r.secrets(), 0); assert.equal(r.paths.length, 0);
});
