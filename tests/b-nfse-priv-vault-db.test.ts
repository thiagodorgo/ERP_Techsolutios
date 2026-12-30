import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { readPrivateNfseCredential, createVaultPrivateNfseRuntime } from "../src/modules/fiscal/providers/private/private-nfse.vault.js";
import { ClosedNfseIssuer } from "../src/modules/fiscal/nfse-issuer.port.js";
import { sealProviderCredential } from "../src/modules/provider-connections/provider-connections.vault.js";
import type { PrivateNfseBinding } from "../src/modules/fiscal/providers/private/private-nfse.contract.js";

test("T-VLT-DB filtros reais, credencial revogada e unicidade vigente", async t => {
  assert.ok(process.env.DATABASE_URL, "Requires migrated disposable GitHub PostgreSQL");
  const db = createPrismaClient(process.env.DATABASE_URL);
  t.after(() => db.$disconnect());
  const tenantId = randomUUID(); const connectionId = randomUUID(); const rowId = randomUUID();
  const actorId = randomUUID(); const kind = "api_token";
  const key = { key: randomBytes(32), version: 1 };
  const keys = { current: () => key, previous: () => null };
  const secret = "synthetic-private-nfse-db-credential";
  const rollback = new Error("rollback synthetic fixture");
  await assert.rejects(withTenantRls(db, tenantId, async tx => {
    await tx.tenant.create({ data: { id: tenantId, name: "Synthetic NFSe", slug: tenantId, status: "active" } });
    await tx.providerConnection.create({ data: { id: connectionId, tenant_id: tenantId, kind: "invoice", provider: "nfeio", environment: "sandbox", label: "Synthetic NFSe", created_by: actorId } });
    const sealed = sealProviderCredential(secret, key, { tenantId, connectionId, kind, rowId });
    const data = { id: rowId, tenant_id: tenantId, connection_id: connectionId, kind, ciphertext: new Uint8Array(sealed.ciphertext), iv: new Uint8Array(sealed.iv), auth_tag: new Uint8Array(sealed.authTag), key_version: sealed.keyVersion, created_by: actorId };
    await tx.providerConnectionCredential.create({ data });
    const binding: PrivateNfseBinding = { tenantId, issuerSettingId: randomUUID(), providerCode: "NFEIO", environment: "sandbox", contractVersion: "nfeio-v1", credentialSecretRef: `secret://provider-connections/${connectionId}`, active: true, emitterId: "synthetic", route: "municipal" };
    const read = (selection = binding, requestedKind: "api_token" | "webhook_secret" = kind) => readPrivateNfseCredential(tx, keys, selection, requestedKind, true);
    assert.equal((await read()).reveal(), secret);
    let transports = 0;
    // Reuse the real fixture transaction; the bridge still sets its tenant context.
    const client = { $transaction: async (work: (transaction: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaClient;
    const runtime = createVaultPrivateNfseRuntime({ client, keys, enabled: true, national: new ClosedNfseIssuer(), transport: async request => {
      transports++;
      assert.equal(request.headers.Authorization, secret);
      return { status: 200, body: { flowStatus: "Issued", number: "42" } };
    } });
    await runtime.assertReady(binding);
    const context = { tenantId, issuerSettingId: binding.issuerSettingId, credentialSecretRef: binding.credentialSecretRef, document: "00000000000191", municipalityCode: "3550308", providerSelection: binding };
    assert.deepEqual(await runtime.queryStatus(context, { externalId: "synthetic" }), { kind: "confirmed", number: "42" });
    assert.equal(transports, 1);
    for (const change of [{ tenantId: randomUUID() }, { environment: "production" as const }, { providerCode: "FOCUSNFE" as const }, { credentialSecretRef: `secret://provider-connections/${randomUUID()}` }]) {
      await assert.rejects(read({ ...binding, ...change }), { code: "private_nfse_credential_missing" });
    }
    await assert.rejects(read(binding, "webhook_secret"), { code: "private_nfse_credential_missing" });
    const indexes = await tx.$queryRaw<{ indexname: string; indexdef: string }[]>`SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='public' AND tablename='provider_connection_credentials' AND indexname='provider_connection_credentials_live_key'`;
    const normalize = (s: string) => s.replaceAll('"', '').replace(/\s+/g, ' ').trim();
    assert.deepEqual(indexes.map(row => ({ name: row.indexname, definition: normalize(row.indexdef) })), [{ name: "provider_connection_credentials_live_key", definition: normalize("CREATE UNIQUE INDEX provider_connection_credentials_live_key ON public.provider_connection_credentials USING btree (tenant_id, connection_id, kind) WHERE (revoked_at IS NULL)") }]);
    await tx.$executeRaw`SAVEPOINT nfse_duplicate`;
    await assert.rejects(tx.providerConnectionCredential.create({ data: { ...data, id: randomUUID() } }), { code: "P2002" });
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT nfse_duplicate`;
    await tx.providerConnectionCredential.update({ where: { id: rowId }, data: { revoked_at: new Date() } });
    await assert.rejects(read(), { code: "private_nfse_credential_missing" });
    await assert.rejects(runtime.assertReady(binding), { code: "nfse_dispatch_closed" });
    assert.equal(transports, 1);
    throw rollback;
  }), error => error === rollback);
});
