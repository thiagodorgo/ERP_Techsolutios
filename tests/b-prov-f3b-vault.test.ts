import assert from "node:assert/strict";
import { test } from "node:test";
import { sealPendingProviderValue, openPendingProviderValue, pendingValueMac } from "../src/modules/provider-connections/provider-connections.vault.js";

const key = { key: Buffer.alloc(32, 7), version: 1 };
const scope = { tenantId: "tenant-a", requestId: "request-a", connectionId: "connection-a", credentialKind: "api_token" as const };
const binding = { tenantId: "tenant-a", proposedBy: "user-a", clientActionId: "action-a", connectionId: "connection-a", credentialKind: "api_token" as const };

test("F3b segredo pendente fica vinculado ao pedido e a marca à ação", () => {
  const sealed = sealPendingProviderValue("credential-value-for-testing", key, scope);
  assert.equal(openPendingProviderValue(sealed, key, scope).reveal(), "credential-value-for-testing");
  assert.throws(() => openPendingProviderValue(sealed, key, { ...scope, requestId: "request-b" }), { code: "decrypt_failed" });
  const mac = pendingValueMac(key, binding, "credential-value-for-testing");
  assert.equal(mac.length, 32);
  assert.deepEqual(mac, pendingValueMac(key, binding, "credential-value-for-testing"));
  assert.notDeepEqual(mac, pendingValueMac(key, { ...binding, clientActionId: "action-b" }, "credential-value-for-testing"));
  assert.notDeepEqual(mac, pendingValueMac(key, binding, "credential-value-different"));
});
