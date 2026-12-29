import assert from "node:assert/strict";
import { test } from "node:test";
import { credentialView, providerConnectionView } from "../src/modules/provider-connections/provider-connections.dto.js";

test("F1 resposta de credencial usa allowlist e não expõe material cifrado", () => {
  const row = { last4: "1234", createdAt: new Date("2026-01-01T00:00:00Z"), ciphertext: Buffer.from("sentinel"), iv: Buffer.alloc(12), authTag: Buffer.alloc(16), keyVersion: 1 };
  assert.deepEqual(credentialView(row), { configured: true, last4: "1234", updatedAt: row.createdAt });
  assert.deepEqual(credentialView(null), { configured: false, last4: null, updatedAt: null });
  assert.equal(JSON.stringify(credentialView(row)).includes("sentinel"), false);
});

test("F1 lista disponibilidade e indicadores sem expor material privado da conexão", () => {
  const now = new Date("2026-01-01T00:00:00Z");
  const row = {
    id: "connection", tenantId: "internal-tenant", kind: "payment", provider: "stripe",
    environment: "sandbox", label: "Stripe teste", status: "draft", isDefault: false,
    createdAt: now, updatedAt: now,
  } as const;
  const apiToken = { last4: "1234", createdAt: now, privateMarker: "internal-material" };
  const stripe = providerConnectionView(row, apiToken, null);
  assert.equal(stripe.adapterAvailable, true);
  assert.deepEqual(stripe.credentials, {
    api_token: { configured: true, last4: "1234", updatedAt: now },
    webhook_secret: { configured: false, last4: null, updatedAt: null },
  });
  assert.equal(Object.hasOwn(stripe, "tenantId"), false);
  assert.equal(JSON.stringify(stripe).includes("internal-material"), false);
  assert.equal(providerConnectionView({ ...row, provider: "asaas" }, null, null).adapterAvailable, false);
});
