import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareCredential } from "../src/modules/provider-connections/credential-write.js";
import { randomBytes } from "node:crypto";

const connection = { id: "c", tenantId: "t", kind: "payment", provider: "stripe", environment: "production", status: "active", label: "A" } as const;
const key = { key: randomBytes(32), version: 1 };
const input = { kind: "api_token", value: "sk_live_12345678901234567890" };
test("F1 troca protegida exige confirmação antes da escrita", () => {
  assert.throws(() => prepareCredential(connection, input, true, key), { code: "second_confirmation_required" });
});
test("F1 valida ambiente e disponibilidade e cifra a primeira gravação", () => {
  const draft = { ...connection, status: "draft" };
  assert.throws(() => prepareCredential(draft, input, false, null), { code: "vault_unavailable" });
  assert.throws(() => prepareCredential({ ...connection, environment: "sandbox" }, input, false, key), { code: "invalid_credential" });
  const result = prepareCredential(draft, input, false, key);
  assert.equal(result.last4, "7890");
  assert.ok(!JSON.stringify(result).includes(input.value));
});

for (const kind of ["api_token", "webhook_secret"] as const) {
  test(`F1 primeira credencial ${kind} em pagamento ativo exige confirmação`, () => {
    const value = kind === "api_token" ? input.value : "whsec_12345678901234567890";
    assert.throws(() => prepareCredential(connection, { kind, value }, false, key), { code: "second_confirmation_required" });
  });
}
