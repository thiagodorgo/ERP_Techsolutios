import assert from "node:assert/strict";
import { test } from "node:test";
import { isProtectedCredentialChange } from "../src/modules/provider-connections/provider-change-policy.js";

test("F1 exige segunda confirmação para trocar credencial de pagamento ativo em produção", () => {
  assert.equal(isProtectedCredentialChange({ kind: "payment", environment: "production", status: "active", credentialConfigured: true }), true);
  assert.equal(isProtectedCredentialChange({ kind: "payment", environment: "production", status: "active", credentialConfigured: false }), true);
  for (const change of [{ kind: "invoice" }, { environment: "sandbox" }, { status: "draft" }]) {
    assert.equal(isProtectedCredentialChange({ kind: "payment", environment: "production", status: "active", credentialConfigured: true, ...change }), false);
  }
});
