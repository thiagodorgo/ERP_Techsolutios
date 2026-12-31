// B-LEG-M10-06f · T-06F-03/04-db — o webhook por conexão com o CONSUMIDOR FINANCEIRO real:
// repetição e eventos fora de ordem gravam UM recibo global por evento do provedor; vínculo
// divergente derruba a transação inteira (envelope + recibo) e o provedor recebe 503 sem nada
// mudar no banco; intenção sem recurso persistido fica retomável sem efeito financeiro.
// Roda só no job backend-postgres (GitHub), com o banco migrado.
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { once } from "node:events";
import express from "express";
import { createProviderWebhookRouter, PROVIDER_WEBHOOK_MOUNT_PATH } from "../src/modules/provider-connections/provider-webhook.routes.js";
import { createProviderWebhookFinancialConsumer } from "../src/modules/provider-connections/provider-webhook.financial.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { sealProviderCredential } from "../src/modules/provider-connections/provider-connections.vault.js";
import { createProviderWebhookRepository, hashProviderWebhookKey } from "../src/modules/provider-connections/provider-webhook-prisma.repository.js";

test("T-06F-03/04-db consumidor financeiro: um recibo por evento, erro não deixa pago", async (t) => {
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
  const credential = sealProviderCredential(webhookSecret, key, {
    tenantId, connectionId, kind: "webhook_secret", rowId: credentialId,
  });
  const eventIds = [`evt_Atomic${randomUUID().slice(0, 8)}`, `evt_Order${randomUUID().slice(0, 8)}`,
    `evt_OrderB${randomUUID().slice(0, 8)}`, `evt_Conflict${randomUUID().slice(0, 8)}`, `evt_NoResource${randomUUID().slice(0, 8)}`];
  const enqueued: { provider: string; externalEventId: string }[] = [];

  t.after(async () => {
    try {
      await db.billingWebhookEvent.deleteMany({ where: { provider: "stripe", external_event_id: { in: eventIds } } });
      await withTenantRls(db, tenantId, async (tx) => {
        const where = { tenant_id: tenantId };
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
        await tx.role.deleteMany({ where: { tenant_id: tenantId } });
        await tx.user.deleteMany({ where });
        await tx.tenant.deleteMany({ where: { id: tenantId } });
      });
    } finally {
      await db.$disconnect();
    }
  });

  const intentIds = { matched: randomUUID(), conflict: randomUUID(), noResource: randomUUID() };
  await withTenantRls(db, tenantId, async (tx) => {
    await tx.tenant.create({ data: { id: tenantId, name: "Organização sintética", slug: tenantId, status: "active" } });
    await tx.user.create({ data: { id: actorId, tenant_id: tenantId, name: "Gestor sintético", email: `${actorId}@example.invalid` } });
    const role = await tx.role.create({ data: {
      tenant_id: tenantId, key: "tenant_admin", name: "Administrador sintético", scope: "tenant",
    } });
    await tx.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: actorId, role_id: role.id } });
    await tx.providerConnection.create({ data: {
      id: connectionId, tenant_id: tenantId, provider: "stripe", environment: "sandbox",
      kind: "payment", status: "active", created_by: actorId, label: "Stripe sintética",
    } });
    await tx.providerConnectionCredential.create({ data: {
      id: credentialId, tenant_id: tenantId, connection_id: connectionId, kind: "webhook_secret",
      ciphertext: new Uint8Array(credential.ciphertext), iv: new Uint8Array(credential.iv),
      auth_tag: new Uint8Array(credential.authTag), key_version: key.version, created_by: actorId,
    } });
    await tx.providerWebhookRoute.create({ data: {
      tenant_id: tenantId, connection_id: connectionId, created_by: actorId,
      webhook_key_hash: hashProviderWebhookKey(routeKey),
    } });

    const branch = await tx.branch.create({ data: { tenant_id: tenantId, code: "atomic", name: "Filial", kind: "FILIAL" } });
    const yard = await tx.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name: "Pátio", address: "Rua" } });
    await tx.yardArea.create({ data: { tenant_id: tenantId, yard_id: yard.id, name: "Quadra", kind: "BLOCK" } });
    const profile = await tx.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
    // Um processo por intenção: só cabe um link aberto por processo (`impound_payment_intents_live_link_key`).
    const newProcess = async () => (await tx.impoundProcess.create({ data: {
      tenant_id: tenantId, yard_id: yard.id, profile_id: profile.id, origin_authority: "Autoridade",
      vehicle_unidentified: true, unidentified_reason: "Aguardando vistoria",
      status: "ACTIVE_CUSTODY", entered_at: new Date(),
      regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days,
      regime_notice_edict_day: profile.notice_edict_day, regime_auction_eligible_day: profile.auction_eligible_day,
      regime_auction_edict_business_days: profile.auction_edict_business_days,
      regime_daily_model: profile.daily_model, regime_daily_cap: profile.daily_cap, regime_release_requirements: [],
    } })).id;
    const account = { tenant_id: tenantId, provider: "stripe", payment_connection_id: connectionId };
    const baseIntent = {
      ...account, amount: 101, methods: ["credit_card"],
      payer_name: "Pagador sintético", payer_document: "00000000000",
      expires_at: new Date(Date.now() + 3_600_000), settled_charge_ids: [],
    };
    await tx.impoundPaymentIntent.create({ data: {
      ...baseIntent, process_id: await newProcess(), id: intentIds.matched, external_charge_id: `cs_atomic${randomUUID().replaceAll("-", "")}`,
    } });
    await tx.impoundPaymentRef.create({ data: { ...account, intent_id: intentIds.matched } });
    // Vínculo divergente: o provedor do ref não é o da conexão — o consumidor tem de recusar.
    await tx.impoundPaymentIntent.create({ data: {
      ...baseIntent, process_id: await newProcess(), id: intentIds.conflict, external_charge_id: `cs_conflict${randomUUID().replaceAll("-", "")}`,
    } });
    await tx.impoundPaymentRef.create({ data: {
      tenant_id: tenantId, provider: "legacy", payment_connection_id: connectionId, intent_id: intentIds.conflict,
    } });
    // Sem recurso persistido: envelope aceito, nenhum recibo (retomável pela reconsulta).
    await tx.impoundPaymentIntent.create({ data: { ...baseIntent, process_id: await newProcess(), id: intentIds.noResource } });
    await tx.impoundPaymentRef.create({ data: { ...account, intent_id: intentIds.noResource } });
  });

  const keys = { current: () => key, previous: () => null };
  const store = createProviderWebhookRepository(db, keys, createProviderWebhookFinancialConsumer({
    enqueueReconcile: async (input) => { enqueued.push(input); },
  }));
  const app = express();
  app.use(PROVIDER_WEBHOOK_MOUNT_PATH, createProviderWebhookRouter(async () => store));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => { server.closeAllConnections(); return new Promise<void>((resolve) => server.close(() => resolve())); });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}${PROVIDER_WEBHOOK_MOUNT_PATH}`;

  function sign(eventId: string, intent: string) {
    const raw = Buffer.from(JSON.stringify({
      id: eventId, livemode: false,
      data: { object: { id: "cs_bodyNeverDecides", metadata: { external_reference: `patio:${intent}`, tenant_id: tenantId } } },
    }));
    const now = Math.floor(Date.now() / 1000);
    const digest = createHmac("sha256", webhookSecret).update(`${now}.`).update(raw).digest("hex");
    return { raw, signature: `t=${now},v1=${digest}` };
  }

  async function send(eventId: string, intent: string) {
    const { raw, signature } = sign(eventId, intent);
    const response = await fetch(`${base}/${routeKey}`, {
      method: "POST", body: raw, headers: { "stripe-signature": signature },
    });
    return { status: response.status, body: await response.text() };
  }

  async function snapshot() {
    const global_ = await db.billingWebhookEvent.findMany({
      where: { provider: "stripe", external_event_id: { in: eventIds } },
      orderBy: { external_event_id: "asc" },
      select: {
        external_event_id: true, external_reference: true, external_resource_id: true,
        provenance: true, signature_ok: true, status: true,
      },
    });
    const scoped = await withTenantRls(db, tenantId, async (tx) => ({
      envelopes: await tx.providerWebhookEvent.findMany({
        where: { tenant_id: tenantId }, orderBy: { provider_event_id: "asc" },
        select: { provider_event_id: true, intent_id: true, outcome: true, reject_reason: true },
      }),
      intents: await tx.impoundPaymentIntent.findMany({
        where: { tenant_id: tenantId }, orderBy: { id: "asc" },
        select: { id: true, status: true, paid_amount: true, applied_amount: true, settled_at: true },
      }),
    }));
    return { ...scoped, receipts: global_ };
  }

  await t.test("T-06F-03-db repetição grava um envelope e um recibo global, com um disparo de reconciliação", async () => {
    const [first, replay] = [await send(eventIds[0]!, intentIds.matched), await send(eventIds[0]!, intentIds.matched)];
    assert.deepEqual(first, { status: 200, body: "{}" });
    assert.deepEqual(replay, { status: 200, body: "{}" });
    const after = await snapshot();
    assert.deepEqual(after.envelopes, [{
      provider_event_id: eventIds[0]!, intent_id: intentIds.matched, outcome: "accepted", reject_reason: null,
    }]);
    assert.equal(after.receipts.length, 1);
    const receipt = after.receipts[0]!;
    assert.equal(receipt.external_event_id, eventIds[0]);
    assert.equal(receipt.external_reference, `patio:${intentIds.matched}`);
    // R-WH-4: o recurso vem do vínculo persistido (cs_atomic…), nunca do corpo (cs_bodyNeverDecides).
    assert.match(receipt.external_resource_id ?? "", /^cs_atomic/);
    assert.equal(receipt.provenance, "webhook");
    assert.equal(receipt.signature_ok, true);
    assert.equal(receipt.status, "received");
    assert.deepEqual(enqueued, [{ provider: "stripe", externalEventId: eventIds[0] }]);
  });

  await t.test("T-06F-03-db eventos fora de ordem gravam um recibo cada, sem duplicar", async () => {
    // O segundo evento (atualização tardia) chega ANTES do primeiro (captura): um recibo por evento.
    assert.deepEqual(await send(eventIds[2]!, intentIds.matched), { status: 200, body: "{}" });
    assert.deepEqual(await send(eventIds[1]!, intentIds.matched), { status: 200, body: "{}" });
    assert.deepEqual(await send(eventIds[2]!, intentIds.matched), { status: 200, body: "{}" });
    const after = await snapshot();
    const receipts = after.receipts.map((row) => row.external_event_id);
    assert.deepEqual(new Set(receipts), new Set([eventIds[0], eventIds[1], eventIds[2]]));
    assert.equal(receipts.length, 3);
    assert.equal(after.envelopes.length, 3);
    assert.equal(enqueued.length, 3);
    // A baixa única por intenção é garantida pelo reconciliador (recibo → reconsulta → aplicação
    // idempotente); as intenções seguem pendentes até a reconciliação — nada foi pago aqui.
    assert.ok(after.intents.every((intent) => intent.status === "pending" && Number(intent.paid_amount) === 0));
  });

  await t.test("T-06F-04-db vínculo divergente: 503, transação inteira volta, snapshot igual", async () => {
    const before = await snapshot();
    const enqueuedBefore = enqueued.length;
    const response = await send(eventIds[3]!, intentIds.conflict);
    assert.equal(response.status, 503);
    const after = await snapshot();
    assert.deepEqual(after, before); // envelope, recibos e intenções intactos
    assert.equal(enqueued.length, enqueuedBefore);
  });

  await t.test("T-06F-04-db intenção sem recurso persistido: envelope aceito, nenhum recibo, retomável", async () => {
    const response = await send(eventIds[4]!, intentIds.noResource);
    assert.deepEqual(response, { status: 200, body: "{}" });
    const after = await snapshot();
    assert.deepEqual(after.envelopes.find((row) => row.provider_event_id === eventIds[4]), {
      provider_event_id: eventIds[4]!, intent_id: intentIds.noResource, outcome: "accepted", reject_reason: null,
    });
    assert.equal(after.receipts.some((row) => row.external_event_id === eventIds[4]), false);
    assert.equal(enqueued.some((row) => row.externalEventId === eventIds[4]), false);
  });
});
