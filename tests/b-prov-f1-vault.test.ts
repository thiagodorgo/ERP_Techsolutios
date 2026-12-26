import assert from "node:assert/strict";
import { test } from "node:test";
import { sealProviderCredential, openProviderCredential } from "../src/modules/provider-connections/provider-connections.vault.js";

const key = { key: Buffer.alloc(32, 7), version: 1 };
const scope = { tenantId: "tenant-a", connectionId: "connection-a", kind: "api_token", rowId: "row-a" };

test("F1 texto cifrado recolado em outra conexão ou organização falha ao decifrar", () => {
  const sealed = sealProviderCredential("credential-value-for-testing", key, scope);
  assert.equal(openProviderCredential(sealed, key, scope).reveal(), "credential-value-for-testing");
  for (const change of [{ tenantId: "tenant-b" }, { connectionId: "connection-b" }, { rowId: "row-b" }, { kind: "webhook_secret" }]) {
    assert.throws(() => openProviderCredential(sealed, key, { ...scope, ...change }), { code: "decrypt_failed" });
  }
});

test("F1 os quatro últimos só existem em segredo de 24 caracteres ou mais", () => {
  assert.equal(sealProviderCredential("1234567890123456", key, scope).last4, null);
  assert.equal(sealProviderCredential("123456789012345678901234", key, scope).last4, "1234");
  assert.throws(() => sealProviderCredential("short", key, scope), { code: "invalid_credential" });
});
