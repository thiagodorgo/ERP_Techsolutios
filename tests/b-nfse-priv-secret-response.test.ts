import assert from "node:assert/strict";
import test from "node:test";
import { NfeIoNfseIssuer } from "../src/modules/fiscal/providers/nfeio/nfeio.adapter.js";
import type { PrivateNfseBinding, PrivateNfseResponse } from "../src/modules/fiscal/providers/private/private-nfse.contract.js";

const token = "synthetic-secret-response-token";
const binding: PrivateNfseBinding = { tenantId: "org", issuerSettingId: "setting", providerCode: "NFEIO", environment: "sandbox", contractVersion: "nfeio-v1", credentialSecretRef: "secret://synthetic", active: true, route: "municipal", emitterId: "company" };
const context = { tenantId: binding.tenantId, issuerSettingId: binding.issuerSettingId, credentialSecretRef: binding.credentialSecretRef, document: "00000000000191", municipalityCode: "3550308", providerSelection: binding };
function issuer(response: PrivateNfseResponse) {
  return new NfeIoNfseIssuer({ enabled: true, binding, readSecret: async () => token, transport: async () => response });
}
for (const [name, response, artifact] of [
  ["number", { status: 200, body: { flowStatus: "Issued", number: token } }, false],
  ["pdf", { status: 200, bytes: Buffer.from(`%PDF-${token}`), contentType: "application/pdf" }, true],
  ["encoded", { status: 200, body: { flowStatus: "Issued", number: Buffer.from(token).toString("base64") } }, false],
] as const) {
  test(`T-SECRET-RESPONSE-${name} fecha resposta que reflete credencial`, async () => {
    const port = issuer(response);
    await assert.rejects(artifact
      ? port.fetchPdf({ ...context, externalId: "invoice", yardId: "yard" })
      : port.queryStatus(context, { externalId: "invoice" }), error => {
      assert.equal((error as { code: string }).code, "private_provider_secret_in_response");
      assert.equal(String(error).includes(token), false);
      assert.equal(JSON.stringify(error).includes(token), false);
      return true;
    });
  });
}
test("T-SECRET-RESPONSE-clean conserva confirmação e bytes sem credencial", async () => {
  assert.deepEqual(await issuer({ status: 200, body: { flowStatus: "Issued", number: "42" } }).queryStatus(context, { externalId: "invoice" }), { kind: "confirmed", number: "42" });
  const bytes = Buffer.from("%PDF-synthetic");
  assert.deepEqual(await issuer({ status: 200, bytes, contentType: "application/pdf" }).fetchPdf({ ...context, externalId: "invoice", yardId: "yard" }), { bytes: Uint8Array.from(bytes) });
});
