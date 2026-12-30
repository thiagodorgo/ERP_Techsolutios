import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { FocusNfseIssuer } from "../src/modules/fiscal/providers/focusnfe/focusnfe.adapter.js";
import { NfeIoNfseIssuer } from "../src/modules/fiscal/providers/nfeio/nfeio.adapter.js";
import { PlugNotasNfseIssuer } from "../src/modules/fiscal/providers/plugnotas/plugnotas.adapter.js";
import { PRIVATE_NFSE_CONTRACTS, privateNfseDecimal, type PrivateNfseProvider } from "../src/modules/fiscal/providers/private/private-nfse.contract.js";

const frozen = [
  ["FOCUSNFE", "focus-v2", "7d2f2701c41afa3c2a0688795daba21ce28423c31ea6f8cb3d5a04bea3084b51"],
  ["NFEIO", "nfeio-v1", "03060236628c725d0973c3f77303205d0b8733902d8d0c7d254aa9da35e2af87"],
  ["PLUGNOTAS", "plugnotas-2.4.2", "bfe5775d235813f1195b20b4d119bf80f370eaf8d8b9fef3d8c1ca65f8ebaff7"],
] as const;
for (const [provider, file, hash] of frozen) {
  test(`T-CONTRACT-12 ${provider} fixture sintética congelada e mapeamento completo`, async () => {
    const contract = JSON.parse(readFileSync(new URL(`./fixtures/nfse-private-contracts/${file}.json`, import.meta.url), "utf8"));
    assert.equal(createHash("sha256").update(JSON.stringify(contract)).digest("hex"), hash);
    assert.equal(contract.provider, provider); assert.equal(contract.contractVersion, PRIVATE_NFSE_CONTRACTS[provider]);
    const binding = { tenantId: "org-test", issuerSettingId: "setting-test", providerCode: provider as PrivateNfseProvider, environment: "sandbox" as const, contractVersion: contract.contractVersion, credentialSecretRef: "secret://test", active: true, emitterId: "company-test", route: "municipal" as const };
    for (const response of contract.responses) {
      const deps = { enabled: true, binding, readSecret: async () => "synthetic-secret", transport: async () => response };
      const adapter = provider === "FOCUSNFE" ? new FocusNfseIssuer(deps) : provider === "NFEIO" ? new NfeIoNfseIssuer(deps) : new PlugNotasNfseIssuer(deps);
      const result = await adapter.queryStatus({ tenantId: binding.tenantId, issuerSettingId: binding.issuerSettingId, document: "00000000000191", municipalityCode: "3550308", credentialSecretRef: binding.credentialSecretRef }, { externalId: "invoice-test" });
      assert.equal(result.kind, response.kind, JSON.stringify(response.body));
    }
  });
}
test("T-AUD-09 centavos permanecem exatos e entrada fracionária é recusada", () => {
  assert.equal(privateNfseDecimal("1"), "0.01"); assert.equal(privateNfseDecimal("12345"), "123.45");
  assert.equal(privateNfseDecimal("999999999999"), "9999999999.99");
  for (const input of ["1.1", "-1", "1e2", "NaN", "9007199254740992"]) assert.throws(() => privateNfseDecimal(input));
});
