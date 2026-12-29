import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { sealProviderCredential } from "../src/modules/provider-connections/provider-connections.vault.js";
import { createProviderWebhookRepository, hashProviderWebhookKey } from "../src/modules/provider-connections/provider-webhook-prisma.repository.js";

test("T-F4C-06/08-db evento Stripe sem cobrança é persistido uma vez após validação local", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "Exige o PostgreSQL migrado do backend-postgres");
  const db = createPrismaClient(url);
  const tenantId = randomUUID();
  const connectionId = randomUUID();
  const actorId = randomUUID();
  const credentialId = randomUUID();
  const routeKey = randomBytes(32).toString("hex");
  const webhookSecret = randomBytes(32).toString("hex");
  const key = { key: randomBytes(32), version: 1 };
  const kind = "webhook_secret";
  const credential = sealProviderCredential(webhookSecret, key, { tenantId, connectionId, kind, rowId: credentialId });
  t.after(async () => {
    try {
      await withTenantRls(db, tenantId, async (tx) => {
        await tx.providerWebhookEvent.deleteMany({ where: { tenant_id: tenantId, connection_id: connectionId } });
        await tx.providerWebhookRoute.deleteMany({ where: { tenant_id: tenantId, connection_id: connectionId } });
        await tx.providerConnectionCredential.deleteMany({ where: { tenant_id: tenantId, connection_id: connectionId } });
        await tx.providerConnection.deleteMany({ where: { tenant_id: tenantId, id: connectionId } });
        await tx.tenant.deleteMany({ where: { id: tenantId } });
      });
    } finally {
      await db.$disconnect();
    }
  });

  await withTenantRls(db, tenantId, async (tx) => {
    await tx.tenant.create({ data: { id: tenantId, name: "Organização sintética", slug: tenantId, status: "active" } });
    await tx.providerConnection.create({ data: {
      id: connectionId, tenant_id: tenantId, provider: "stripe", environment: "sandbox",
      kind: "payment", status: "active", created_by: actorId, label: "Stripe teste",
    } });
    await tx.providerConnectionCredential.create({ data: {
      id: credentialId, tenant_id: tenantId, connection_id: connectionId, kind,
      ciphertext: new Uint8Array(credential.ciphertext), iv: new Uint8Array(credential.iv),
      auth_tag: new Uint8Array(credential.authTag), key_version: key.version, created_by: actorId,
    } });
    await tx.providerWebhookRoute.create({ data: {
      tenant_id: tenantId, connection_id: connectionId, created_by: actorId,
      webhook_key_hash: hashProviderWebhookKey(routeKey),
    } });
  });

  const store = createProviderWebhookRepository(db, { current: () => key, previous: () => null });
  const route = await store.findRoute(routeKey);
  assert.ok(route);
  const body = Buffer.from(JSON.stringify({ id: "evt_fixture", livemode: false, data: { object: { id: "cs_fixture" } } }));
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", webhookSecret).update(`${timestamp}.`).update(body).digest("hex");
  assert.equal(await store.record(route, body), 401);
  assert.equal(await withTenantRls(db, tenantId, (tx) => tx.providerWebhookEvent.count({ where: { tenant_id: tenantId } })), 0);
  assert.equal(await store.record(route, body, `t=${timestamp},v1=${signature}`), 200);
  assert.equal(await store.record(route, body, `t=${timestamp},v1=${signature}`), 200);

  const events = await withTenantRls(db, tenantId, (tx) => tx.providerWebhookEvent.findMany({
    where: { tenant_id: tenantId, connection_id: connectionId },
    select: { intent_id: true, outcome: true, provider_event_id: true, reject_reason: true },
  }));
  assert.deepEqual(events, [{
    intent_id: null, outcome: "unmatched", provider_event_id: "evt_fixture", reject_reason: null,
  }]);
});
