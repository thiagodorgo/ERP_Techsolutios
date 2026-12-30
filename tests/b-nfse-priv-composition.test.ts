import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { ClosedNfseIssuer, type NfseIssuerPort } from "../src/modules/fiscal/nfse-issuer.port.js";
import { composeVaultPrivateNfseIssuer } from "../src/modules/fiscal/providers/private/private-nfse.vault.js";
import type { PrivateNfseBinding } from "../src/modules/fiscal/providers/private/private-nfse.contract.js";

test("T-VLT-COMPOSE serviço conserva emissor nacional com privados desligados", async () => {
  let reads = 0; let transports = 0;
  const national = new ClosedNfseIssuer();
  const client = { async $transaction() { reads++; throw new Error("synthetic failure"); } } as unknown as PrismaClient;
  const key = { key: randomBytes(32), version: 1 };
  const options = { client, keys: { current: () => key, previous: () => null }, national,
    transport: async () => { transports++; return { status: 500 }; } };
  assert.equal(composeVaultPrivateNfseIssuer(options), national);
  assert.equal(composeVaultPrivateNfseIssuer({ ...options, enabled: false }), national);
  const selected: PrivateNfseBinding = { tenantId: "10000000-0000-4000-8000-000000000001", issuerSettingId: "setting", providerCode: "NFEIO", contractVersion: "nfeio-v1", environment: "sandbox", route: "municipal", active: true, emitterId: "synthetic", credentialSecretRef: "secret://provider-connections/10000000-0000-4000-8000-000000000002" };
  const enabled: NfseIssuerPort = composeVaultPrivateNfseIssuer({ ...options, enabled: true });
  assert.notEqual(enabled, national);
  await assert.rejects(enabled.assertReady!(selected), { code: "nfse_dispatch_closed" });
  assert.equal(reads, 1); assert.equal(transports, 0);
});
