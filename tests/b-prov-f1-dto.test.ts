import assert from "node:assert/strict";
import { test } from "node:test";
import { credentialView } from "../src/modules/provider-connections/provider-connections.dto.js";

test("F1 resposta de credencial usa allowlist e não expõe material cifrado", () => {
  const row = { last4: "1234", createdAt: new Date("2026-01-01T00:00:00Z"), ciphertext: Buffer.from("sentinel"), iv: Buffer.alloc(12), authTag: Buffer.alloc(16), keyVersion: 1 };
  assert.deepEqual(credentialView(row), { configured: true, last4: "1234", updatedAt: row.createdAt });
  assert.deepEqual(credentialView(null), { configured: false, last4: null, updatedAt: null });
  assert.equal(JSON.stringify(credentialView(row)).includes("sentinel"), false);
});
