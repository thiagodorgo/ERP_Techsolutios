import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { once } from "node:events";
import express from "express";
import { createProviderWebhookRouter, PROVIDER_WEBHOOK_MOUNT_PATH } from "../src/modules/provider-connections/provider-webhook.routes.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { sealProviderCredential } from "../src/modules/provider-connections/provider-connections.vault.js";
import { ProviderStore } from "../src/modules/provider-connections/provider-store.js";
import { createProviderWebhookRepository, hashProviderWebhookKey, type ProviderWebhookSink } from "../src/modules/provider-connections/provider-webhook-prisma.repository.js";

test("T-F4C-01/18-db esquema migrado conserva o vínculo tipado e a deduplicação", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "Exige o PostgreSQL migrado do backend-postgres");
  const db = createPrismaClient(url);
  t.after(() => db.$disconnect());

  const constraints = await db.$queryRaw<Array<{ name: string; definition: string; validated: boolean }>>`
    SELECT conname AS name, pg_get_constraintdef(oid) AS definition, convalidated AS validated
    FROM pg_constraint
    WHERE (conrelid = 'provider_webhook_routes'::regclass AND conname = 'provider_webhook_routes_connection_fkey')
       OR (conrelid = 'provider_webhook_events'::regclass AND conname IN (
         'provider_webhook_events_connection_fkey', 'provider_webhook_events_intent_fkey', 'provider_webhook_events_event_key'
       ))
  `;
  assert.deepEqual(Object.fromEntries(constraints.map(({ name, definition, validated }) => [
    name, { definition: definition.replace(/\s+/g, " ").trim(), validated },
  ])), {
    provider_webhook_routes_connection_fkey: {
      definition: "FOREIGN KEY (tenant_id, connection_id, connection_kind) REFERENCES provider_connections(tenant_id, id, kind) ON DELETE RESTRICT",
      validated: true,
    },
    provider_webhook_events_connection_fkey: {
      definition: "FOREIGN KEY (tenant_id, connection_id, connection_kind) REFERENCES provider_connections(tenant_id, id, kind) ON DELETE RESTRICT",
      validated: true,
    },
    provider_webhook_events_intent_fkey: {
      definition: "FOREIGN KEY (tenant_id, intent_id) REFERENCES impound_payment_intents(tenant_id, id) ON DELETE RESTRICT",
      validated: true,
    },
    provider_webhook_events_event_key: {
      definition: "UNIQUE (tenant_id, connection_id, provider_event_id)",
      validated: true,
    },
  });
});

test("T-F4C-08-db evento Stripe sem cobrança é persistido uma vez após validação local", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "Exige o PostgreSQL migrado do backend-postgres");
  const db = createPrismaClient(url);
  const tenantId = randomUUID();
  const connectionId = randomUUID();
  const otherTenantId = randomUUID();
  const otherConnectionId = randomUUID();
  const foreignConnectionId = randomUUID();
  const actorId = randomUUID();
  const credentialId = randomUUID();
  const routeKey = randomBytes(32).toString("hex");
  const webhookSecret = randomBytes(32).toString("hex");
  const key = { key: randomBytes(32), version: 1 };
  const kind = "webhook_secret";
  const credential = sealProviderCredential(webhookSecret, key, { tenantId, connectionId, kind, rowId: credentialId });
  t.after(async () => {
    try {
      for (const id of [tenantId, otherTenantId]) {
        await withTenantRls(db, id, async (tx) => {
          const where = { tenant_id: id };
          await tx.auditLog.deleteMany({ where });
          await tx.providerWebhookEvent.deleteMany({ where });
          await tx.providerWebhookRoute.deleteMany({ where });
          await tx.providerConnectionCredential.deleteMany({ where });
          await tx.impoundPaymentRef.deleteMany({ where });
          await tx.impoundPaymentIntent.deleteMany({ where });
          await tx.impoundProcess.deleteMany({ where });
          await tx.jurisdictionProfile.deleteMany({ where });
          await tx.yardArea.deleteMany({ where });
          await tx.yard.deleteMany({ where });
          await tx.branch.deleteMany({ where });
          await tx.providerConnection.deleteMany({ where });
          await tx.userRoleAssignment.deleteMany({ where });
          await tx.role.deleteMany({ where: { tenant_id: id } });
          await tx.user.deleteMany({ where });
          await tx.tenant.deleteMany({ where: { id } });
        });
      }
    } finally {
      await db.$disconnect();
    }
  });

  await withTenantRls(db, tenantId, async (tx) => {
    await tx.tenant.create({ data: { id: tenantId, name: "Organização sintética", slug: tenantId, status: "active" } });
    await tx.user.create({ data: { id: actorId, tenant_id: tenantId, name: "Gestor sintético", email: `${actorId}@example.invalid` } });
    const role = await tx.role.create({ data: {
      tenant_id: tenantId, key: "tenant_admin", name: "Administrador sintético", scope: "tenant",
    } });
    await tx.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: actorId, role_id: role.id } });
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

  const keys = { current: () => key, previous: () => null };
  const store = createProviderWebhookRepository(db, keys);
  const route = await store.findRoute(routeKey);
  assert.ok(route);
  assert.deepEqual(route, { tenant_id: tenantId, connection_id: connectionId });
  const body = Buffer.from(JSON.stringify({ id: "evt_fixture", livemode: false, data: { object: { id: "cs_fixture" } } }));
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", webhookSecret).update(`${timestamp}.`).update(body).digest("hex");
  assert.equal(await store.record(route, routeKey, body), 401);
  assert.equal(await withTenantRls(db, tenantId, (tx) => tx.providerWebhookEvent.count({ where: { tenant_id: tenantId } })), 0);
  assert.equal(await store.record(route, routeKey, body, `t=${timestamp},v1=${signature}`), 200);
  assert.equal(await store.record(route, routeKey, body, `t=${timestamp},v1=${signature}`), 200);

  const events = await withTenantRls(db, tenantId, (tx) => tx.providerWebhookEvent.findMany({
    where: { tenant_id: tenantId, connection_id: connectionId },
    select: { intent_id: true, outcome: true, provider_event_id: true, reject_reason: true },
  }));
  assert.deepEqual(events, [{
    intent_id: null, outcome: "unmatched", provider_event_id: "evt_fixture", reject_reason: null,
  }]);

  async function seedPayment(tenant: string, connection: string) {
    return withTenantRls(db, tenant, async (tx) => {
      const where = { tenant_id: tenant };
      if (tenant !== tenantId) {
        await tx.tenant.create({ data: { id: tenant, name: "Outra organização", slug: tenant, status: "active" } });
      }
      if (connection !== connectionId) {
        await tx.providerConnection.create({ data: {
          ...where, id: connection, provider: "stripe", environment: "sandbox", kind: "payment",
          status: "active", created_by: actorId, label: "Outra conexão",
        } });
      }
      const branch = await tx.branch.create({ data: { ...where, code: connection.slice(0, 8), name: "Filial", kind: "FILIAL" } });
      const yard = await tx.yard.create({ data: { ...where, branch_id: branch.id, name: connection, address: "Rua" } });
      await tx.yardArea.create({ data: { ...where, yard_id: yard.id, name: "Quadra", kind: "BLOCK" } });
      const profile = await tx.jurisdictionProfile.create({ data: {
        ...where, name: connection, scope: "PUBLIC_AGREEMENT",
      } });
      const process = await tx.impoundProcess.create({ data: {
        ...where, yard_id: yard.id, profile_id: profile.id, origin_authority: "Autoridade",
        vehicle_unidentified: true, unidentified_reason: "Aguardando vistoria",
        status: "ACTIVE_CUSTODY", entered_at: new Date(),
        regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days,
        regime_notice_edict_day: profile.notice_edict_day, regime_auction_eligible_day: profile.auction_eligible_day,
        regime_auction_edict_business_days: profile.auction_edict_business_days,
        regime_daily_model: profile.daily_model, regime_daily_cap: profile.daily_cap, regime_release_requirements: [],
      } });
      const account = { ...where, provider: "stripe", payment_connection_id: connection };
      const intent = await tx.impoundPaymentIntent.create({ data: {
        ...account, process_id: process.id, amount: 11, methods: ["pix"], payer_name: "Pagador",
        payer_document: "00000000000", expires_at: new Date(Date.now() + 3600000), settled_charge_ids: [],
      } });
      await tx.impoundPaymentRef.create({ data: { ...account, intent_id: intent.id } });
      return intent.id;
    });
  }

  const localId = await seedPayment(tenantId, otherConnectionId);
  const matchedId = await seedPayment(tenantId, connectionId);
  const foreignId = await seedPayment(otherTenantId, foreignConnectionId);
  const deliveries: Parameters<ProviderWebhookSink["deliver"]>[0][] = [];
  const deliveringStore = createProviderWebhookRepository(db, keys, {
    async deliver(event) { deliveries.push(event); },
  });
  const app = express();
  app.use(PROVIDER_WEBHOOK_MOUNT_PATH, createProviderWebhookRouter(async () => deliveringStore));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => { server.closeAllConnections(); return new Promise<void>((resolve) => server.close(() => resolve())); });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}${PROVIDER_WEBHOOK_MOUNT_PATH}`;

  function sign(eventId: string, intent: string, claimedTenant: string) {
    const raw = Buffer.from(JSON.stringify({
      id: eventId, livemode: false, tenant_id: claimedTenant,
      data: { object: { id: "cs_fixture", metadata: { external_reference: `patio:${intent}`, tenant_id: claimedTenant } } },
    }));
    const now = Math.floor(Date.now() / 1000);
    const digest = createHmac("sha256", webhookSecret).update(`${now}.`).update(raw).digest("hex");
    return { raw, signature: `t=${now},v1=${digest}` };
  }

  async function send(eventId: string, intent: string, claimedTenant: string, key = routeKey) {
    const { raw, signature } = sign(eventId, intent, claimedTenant);
    const response = await fetch(`${base}/${key}`, {
      method: "POST", body: raw, headers: { "stripe-signature": signature },
    });
    return { status: response.status, body: await response.text() };
  }

  async function snapshot(id: string) {
    return withTenantRls(db, id, async (tx) => {
      const where = { tenant_id: id };
      return {
        intents: await tx.impoundPaymentIntent.findMany({ where, orderBy: { id: "asc" } }),
        refs: await tx.impoundPaymentRef.findMany({ where, orderBy: { intent_id: "asc" } }),
        events: await tx.providerWebhookEvent.findMany({
          where, orderBy: { provider_event_id: "asc" },
          select: { tenant_id: true, connection_id: true, provider_event_id: true, intent_id: true, outcome: true, reject_reason: true },
        }),
        audit: await tx.auditLog.findMany({ where, select: { action: true, entity_id: true, metadata: true } }),
      };
    });
  }

  const before = await snapshot(tenantId);
  const foreignBefore = await snapshot(otherTenantId);
  await t.test("T-F4C-04 outra conexão da mesma organização é rejeitada e auditada uma vez", async () => {
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(await send("evt_Cross", localId, tenantId), { status: 200, body: "{}" });
    }
    const after = await snapshot(tenantId);
    assert.deepEqual(after.intents, before.intents);
    assert.deepEqual(after.refs, before.refs);
    assert.deepEqual(after.events, [{
      tenant_id: tenantId, connection_id: connectionId, provider_event_id: "evt_Cross", intent_id: localId,
      outcome: "rejected", reject_reason: "cross_connection_event",
    }, ...before.events]);
    assert.deepEqual(after.audit, [{
      action: "provider_webhook.cross_connection_event", entity_id: connectionId,
      metadata: { connectionId, reason: "cross_connection_event" },
    }]);
    assert.deepEqual(deliveries, []);
  });

  await t.test("T-F4C-05/06/07 evento válido é vinculado e entregue uma vez mesmo com repetição", async () => {
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(await send("evt_Forged", matchedId, otherTenantId), { status: 200, body: "{}" });
    }
    const after = await snapshot(tenantId);
    assert.deepEqual(after.events.find(event => event.provider_event_id === "evt_Forged"), {
      tenant_id: tenantId, connection_id: connectionId, provider_event_id: "evt_Forged",
      intent_id: matchedId, outcome: "accepted", reject_reason: null,
    });
    assert.equal(after.events.length, before.events.length + 2);
    assert.equal(after.audit.length, 1);
    assert.deepEqual(after.intents, before.intents);
    assert.deepEqual(after.refs, before.refs);
    assert.deepEqual(await snapshot(otherTenantId), foreignBefore);
    assert.deepEqual(deliveries, [{ tenantId, connectionId, intentId: matchedId, providerEventId: "evt_Forged" }]);
  });

  await t.test("T-F4C-10 consumidor padrão só registra o evento aceito", async () => {
    const initial = await snapshot(tenantId);
    const { raw, signature } = sign("evt_StoreOnly", matchedId, tenantId);
    assert.equal(await store.record(route, routeKey, raw, signature), 200);
    const after = await snapshot(tenantId);
    assert.deepEqual(after.intents, initial.intents);
    assert.deepEqual(after.refs, initial.refs);
    assert.deepEqual(after.audit, initial.audit);
    assert.deepEqual(after.events.find(event => event.provider_event_id === "evt_StoreOnly"), {
      tenant_id: tenantId, connection_id: connectionId, provider_event_id: "evt_StoreOnly", intent_id: matchedId,
      outcome: "accepted", reject_reason: null,
    });
  });

  await t.test("F4c falha do consumidor desfaz o registro e permite nova entrega", async () => {
    const initial = await snapshot(tenantId);
    const failure = new Error("consumer_unavailable");
    const unavailable = createProviderWebhookRepository(db, keys, {
      async deliver() { throw failure; },
    });
    const { raw, signature } = sign("evt_Retry", matchedId, tenantId);
    await assert.rejects(unavailable.record(route, routeKey, raw, signature), error => error === failure);
    assert.deepEqual(await snapshot(tenantId), initial);

    const retried: Parameters<ProviderWebhookSink["deliver"]>[0][] = [];
    const recovered = createProviderWebhookRepository(db, keys, {
      async deliver(event) { retried.push(event); },
    });
    assert.equal(await recovered.record(route, routeKey, raw, signature), 200);
    assert.equal(await recovered.record(route, routeKey, raw, signature), 200);
    assert.deepEqual(retried, [{ tenantId, connectionId, intentId: matchedId, providerEventId: "evt_Retry" }]);
    assert.equal((await snapshot(tenantId)).events.filter(event => event.provider_event_id === "evt_Retry").length, 1);
  });

  await t.test("T-F4C-14 referência alheia e desconhecida têm resposta e registro iguais", async () => {
    const initial = await snapshot(tenantId);
    const unknown = await send("evt_Unknown", randomUUID(), otherTenantId);
    assert.deepEqual(unknown, { status: 200, body: "{}" });
    assert.deepEqual(await send("evt_Foreign", foreignId, otherTenantId), unknown);
    const after = await snapshot(tenantId);
    assert.deepEqual(after.audit, initial.audit);
    assert.deepEqual(after.intents, initial.intents);
    assert.deepEqual(after.refs, initial.refs);
    assert.equal(after.events.length, initial.events.length + 2);
    for (const id of ["evt_Unknown", "evt_Foreign"]) {
      assert.deepEqual(after.events.find(event => event.provider_event_id === id), {
        tenant_id: tenantId, connection_id: connectionId, provider_event_id: id,
        intent_id: null, outcome: "unmatched", reject_reason: null,
      });
    }
    assert.deepEqual(await snapshot(otherTenantId), foreignBefore);
    assert.equal(deliveries.length, 1);
  });

  await t.test("chave revogada ou organização suspensa respondem como chave inexistente", async () => {
    const missing = await send("evt_Missing", localId, tenantId, randomBytes(32).toString("hex"));
    assert.equal(missing.status, 404);
    const initial = await snapshot(tenantId);
    await withTenantRls(db, tenantId, (tx) => tx.tenant.update({ where: { id: tenantId }, data: { status: "inactive" } }));
    assert.deepEqual(await send("evt_Suspended", localId, tenantId), missing);
    assert.equal(await store.record(route, routeKey, body), 404);
    await withTenantRls(db, tenantId, async (tx) => {
      await tx.tenant.update({ where: { id: tenantId }, data: { status: "active" } });
      await tx.providerWebhookRoute.updateMany({
        where: { tenant_id: tenantId, connection_id: connectionId }, data: { revoked_at: new Date() },
      });
    });
    assert.deepEqual(await send("evt_Revoked", localId, tenantId), missing);
    assert.equal(await store.record(route, routeKey, body), 404);
    assert.deepEqual(await snapshot(tenantId), initial);
  });

  await t.test("T-F4C-09/17 e J1-SEG-01 · rotação guarda só a impressão e ativa após confirmar cópia", async () => {
    const actor = { tenantId, userId: actorId, roles: ["tenant_admin"], permissions: ["provider_connections:manage"] };
    const manager = new ProviderStore(db, actor);
    const first = await manager.rotateWebhookKey(connectionId);
    assert.equal(await store.findRoute(first.webhookKey), null);
    await manager.confirmWebhookKey(connectionId, first.confirmationId);
    assert.deepEqual(await store.findRoute(first.webhookKey), route);
    const second = await manager.rotateWebhookKey(connectionId);
    assert.equal(await store.findRoute(second.webhookKey), null);
    assert.deepEqual(await store.findRoute(first.webhookKey), route);
    assert.deepEqual(await manager.confirmWebhookKey(connectionId, second.confirmationId), { confirmed: true });
    assert.deepEqual(await manager.confirmWebhookKey(connectionId, second.confirmationId), { confirmed: true });
    const stored = await withTenantRls(db, tenantId, (tx) => tx.providerWebhookRoute.findMany({
      where: { tenant_id: tenantId, connection_id: connectionId },
      select: { webhook_key_hash: true, revoked_at: true },
    }));
    const firstHash = hashProviderWebhookKey(first.webhookKey);
    const secondHash = hashProviderWebhookKey(second.webhookKey);
    assert.equal(stored.length, 3);
    assert.ok(stored.find(row => row.webhook_key_hash === firstHash)?.revoked_at instanceof Date);
    assert.deepEqual(stored.filter(row => row.revoked_at === null), [{ webhook_key_hash: secondHash, revoked_at: null }]);
    assert.equal(await store.findRoute(first.webhookKey), null);
    assert.deepEqual(await store.findRoute(second.webhookKey), route);
    await withTenantRls(db, tenantId, (tx) => tx.providerWebhookRoute.updateMany({
      where: { tenant_id: tenantId, connection_id: connectionId, webhook_key_hash: secondHash },
      data: { created_at: new Date(0) },
    }));
    const readRoutes = () => withTenantRls(db, tenantId, (tx) => tx.providerWebhookRoute.findMany({
      where: { tenant_id: tenantId, connection_id: connectionId },
      orderBy: { webhook_key_hash: "asc" },
    }));
    const beforeExpiredReplay = await snapshot(tenantId);
    const routesBeforeExpiredReplay = await readRoutes();
    await assert.rejects(manager.confirmWebhookKey(connectionId, second.confirmationId), {
      status: 409,
      code: "webhook_key_confirmation_expired",
    });
    assert.deepEqual(await snapshot(tenantId), beforeExpiredReplay);
    assert.deepEqual(await readRoutes(), routesBeforeExpiredReplay);
    assert.deepEqual(await store.findRoute(second.webhookKey), route);
    const audit = (await snapshot(tenantId)).audit.filter(event => event.action === "provider_connection.webhook_key_created");
    assert.equal(audit.length, 2);
    assert.deepEqual(audit.map(event => event.metadata), Array.from({ length: 2 }, () => ({
      action: "provider_connection.webhook_key_created", connectionId, actorRoles: actor.roles,
    })));
  });

  await t.test("T-F4C-13 conexão fiscal não recebe chave de aviso de pagamento", async () => {
    const invoice = await withTenantRls(db, tenantId, (tx) => tx.providerConnection.create({ data: {
      tenant_id: tenantId, kind: "invoice", provider: "focusnfe", environment: "sandbox",
      label: "Nota sintética", created_by: actorId,
    } }));
    const manager = new ProviderStore(db, {
      tenantId, userId: actorId, roles: ["tenant_admin"], permissions: ["provider_connections:manage"],
    });
    await assert.rejects(manager.rotateWebhookKey(invoice.id), { status: 422, code: "webhook_not_supported_for_kind" });
    assert.equal(await withTenantRls(db, tenantId, (tx) => tx.providerWebhookRoute.count({
      where: { tenant_id: tenantId, connection_id: invoice.id },
    })), 0);
  });
});
