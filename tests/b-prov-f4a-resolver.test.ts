import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveProviderForYard,
  type ProviderResolutionInput,
  type ProviderResolverReader,
} from "../src/modules/provider-connections/provider-resolver.js";

const request: ProviderResolutionInput = {
  tenantId: "organization",
  yardId: "yard",
  kind: "payment",
  environment: "sandbox",
};
const preferred = { id: "assigned", provider: "stripe", status: "active" };
const fallback = { id: "default", provider: "stripe", status: "active" };

function reader(overrides: Partial<ProviderResolverReader> = {}): ProviderResolverReader {
  return {
    async isYardActive() { return true; },
    async findAssignedConnection() { return preferred; },
    async findDefaultConnection() { return fallback; },
    async hasReadableCredential() { return true; },
    ...overrides,
  };
}

const hasAdapter = (provider: string) => provider === "stripe";

test("T-F4A-02 a atribuição do pátio vence o padrão", async () => {
  const resolved = await resolveProviderForYard(reader({
    async hasReadableCredential(connectionId) { return connectionId === preferred.id; },
  }), request, hasAdapter);
  assert.deepEqual(resolved, {
    connectionId: preferred.id,
    provider: "stripe",
    environment: "sandbox",
    source: "yard",
  });
});

test("T-F4A-03 sem atribuição usa o padrão da organização", async () => {
  const resolved = await resolveProviderForYard(reader({
    async findAssignedConnection() { return null; },
  }), request, hasAdapter);
  assert.deepEqual(resolved, {
    connectionId: fallback.id,
    provider: "stripe",
    environment: "sandbox",
    source: "organization_default",
  });
});

test("T-F4A-04 sem atribuição e sem padrão recusa", async () => {
  await assert.rejects(resolveProviderForYard(reader({
    async findAssignedConnection() { return null; },
    async findDefaultConnection() { return null; },
  }), request, hasAdapter), { status: 422, code: "provider_not_configured" });
});

test("T-F4A-05 atribuição aposentada recusa mesmo com padrão ativo", async () => {
  await assert.rejects(resolveProviderForYard(reader({
    async findAssignedConnection() { return { ...preferred, status: "retired" }; },
  }), request, hasAdapter), { status: 422, code: "yard_provider_not_active" });
});

test("T-F4A-06 pátio ausente ou inativo recusa antes de buscar conexão", async () => {
  const inactive = reader({
    async isYardActive() { return false; },
    async findAssignedConnection() { throw new Error("Consulta após pátio recusado"); },
  });
  for (const yardId of [null, request.yardId]) {
    await assert.rejects(resolveProviderForYard(inactive, { ...request, yardId }, hasAdapter), {
      status: 422,
      code: "yard_required",
    });
  }
});

test("T-F4A-07 adaptador indisponível e credencial ilegível recusam", async () => {
  const unreadable = reader({ async hasReadableCredential() { return false; } });
  await assert.rejects(resolveProviderForYard(unreadable, request, () => false), {
    status: 422,
    code: "adapter_unavailable",
  });
  await assert.rejects(resolveProviderForYard(unreadable, request, hasAdapter), {
    status: 422,
    code: "credential_unreadable",
  });
});

test("T-F4A-09 histórico de produto lê a origem e a conexão gravadas", async () => {
  const { randomUUID } = await import("node:crypto");
  const { Prisma } = await import("@prisma/client");
  const { RlsPrismaImpoundPaymentRepository } = await import("../src/modules/impound-payments/impound-payment-prisma.repository.js");
  const { ImpoundPaymentService, ORGANIZATION_SCOPE_READER } = await import("../src/modules/impound-payments/impound-payment.service.js");
  const tenantId = randomUUID();
  const processId = randomUUID();
  const assignedId = randomUUID();
  const now = new Date();
  const zero = new Prisma.Decimal(0);
  const row = {
    id: randomUUID(), tenant_id: tenantId, process_id: processId, status: "pending", currency: "BRL",
    amount: new Prisma.Decimal(350), paid_amount: zero, applied_amount: zero, held_amount: zero, refunded_amount: zero,
    methods: ["pix"], payer_name: "Pagador", payer_document: "00000000000", provider: "stripe",
    provider_source: "yard", payment_connection_id: assignedId, payment_group_id: null, payment_group_connection_id: null,
    expires_at: now, settled_charge_ids: [], created_at: now, updated_at: now,
  };
  const tx = {
    $executeRaw: async () => undefined,
    $queryRaw: async () => [{ id: processId, tenant_id: tenantId }],
    impoundPaymentIntent: { findMany: async () => [row] },
  };
  const client = { $transaction: async (work: (value: typeof tx) => unknown) => work(tx) };
  const repository = new RlsPrismaImpoundPaymentRepository(client as unknown as import("@prisma/client").PrismaClient);
  const service = new ImpoundPaymentService(
    repository, undefined, undefined, undefined, ORGANIZATION_SCOPE_READER, { get: async () => ({}) },
  );
  const [historical] = await service.list({ tenantId, userId: randomUUID(), roles: ["manager"], permissions: [] }, processId);
  assert.deepEqual(
    { provider: historical?.provider, source: historical?.providerSource, account: historical?.account },
    { provider: "stripe", source: "yard", account: { scope: "organization", connectionId: assignedId } },
  );
});

test("T-F4A-09 consulta, cancelamento e estorno usam a credencial da conexão gravada", async (t) => {
  const { randomBytes, randomUUID } = await import("node:crypto");
  const { env } = await import("../src/config/env.js");
  const { sealProviderCredential } = await import("../src/modules/provider-connections/provider-connections.vault.js");
  const { composePatioRecovery, createRecordedPatioPaymentPortResolver } = await import("../src/modules/subscription-billing/outbox/channel.runtime.js");
  const tenantId = randomUUID();
  const assignedId = randomUUID();
  const newDefaultId = randomUUID();
  const intentId = randomUUID();
  const externalReference = "patio:" + intentId;
  const key = { key: randomBytes(32), version: 1 };
  const token = randomBytes(32).toString("hex");
  const previousGate = env.BILLING_PROVIDERS_ENABLED;
  env.BILLING_PROVIDERS_ENABLED = true;
  t.after(() => { env.BILLING_PROVIDERS_ENABLED = previousGate; });
  const credentials = new Map([assignedId, newDefaultId].map(connectionId => {
    const rowId = randomUUID();
    const saved = sealProviderCredential(connectionId === assignedId ? token : randomBytes(32).toString("hex"), key, {
      tenantId, connectionId, kind: "api_token", rowId,
    });
    return [connectionId, {
      id: rowId, ciphertext: saved.ciphertext, iv: saved.iv,
      auth_tag: saved.authTag, key_version: saved.keyVersion,
    }] as const;
  }));
  const tx = {
    $executeRaw: async () => undefined,
    providerConnection: {
      async findFirst({ where }: { where: { id?: string; is_default?: boolean; status?: { in: string[] } } }) {
        if (where.id === assignedId && where.status?.in.includes("retired")) return { id: assignedId };
        return where.is_default || where.id === newDefaultId ? { id: newDefaultId } : null;
      },
    },
    providerConnectionCredential: {
      async findFirst({ where }: { where: { connection_id: string } }) {
        return credentials.get(where.connection_id) ?? null;
      },
    },
  };
  const prisma = { $transaction: async (work: (value: typeof tx) => unknown) => work(tx) };
  const client = prisma as unknown as import("@prisma/client").PrismaClient;
  const resolve = createRecordedPatioPaymentPortResolver(
    client,
    { current: () => key, previous: () => null },
  );
  const birth = { tenantId, provider: "stripe", account: { scope: "organization", connectionId: assignedId } } as const;
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: URL | string, init?: RequestInit) => {
    assert.ok(new Headers(init?.headers).get("authorization") === "Bearer " + token, "Conta Stripe de origem esperada");
    const endpoint = new URL(String(input)).pathname.split("/").slice(-2).join("/");
    calls.push(init?.method + " " + endpoint);
    if (endpoint.endsWith("/cancel")) return Response.json({ id: "pi_open", status: "canceled" });
    if (endpoint.endsWith("/refunds")) {
      return Response.json(init?.method === "POST"
        ? { payment_intent: "pi_paid", status: "succeeded", amount: 35000, charge: { id: "ch_paid", amount_refunded: 35000 } }
        : { data: [], has_more: false });
    }
    if (endpoint.endsWith("/events")) return Response.json({ data: [], has_more: false });
    if (endpoint === "payment_intents/pi_paid") {
      return Response.json({
        id: "pi_paid", currency: "brl", status: "succeeded", amount_received: 35000,
        metadata: { external_reference: externalReference },
        latest_charge: { id: "ch_paid", amount_refunded: 0, disputed: false },
      });
    }
    assert.equal(endpoint, "payment_intents/pi_open");
    return Response.json({ id: "pi_open", status: "requires_payment_method" });
  });

  await t.test("consulta da cobrança", async () => {
    const port = await resolve(birth);
    assert.ok(port, "Conexão histórica disponível para consulta");
    assert.equal((await port.getCharge("pi_open")).status, "pending");
  });
  await t.test("cancelamento da cobrança", async () => {
    const port = await resolve(birth);
    assert.ok(port, "Conexão histórica disponível para cancelamento");
    assert.equal((await port.cancelCharge("pi_open")).status, "cancelled");
  });
  await t.test("estorno da cobrança", async () => {
    const port = await resolve(birth);
    assert.ok(port, "Conexão histórica disponível para estorno");
    assert.equal((await port.refund("pi_paid")).status, "refunded");
  });
  await t.test("busca de eventos para conciliação", async () => {
    const recovery = composePatioRecovery({
      db: client,
      events: { insertIfAbsent: async () => { throw new Error("A busca vazia não insere eventos"); } },
      resolveReference: async reference => reference === externalReference ? { intentId, tenantId } : null,
      resolvePort: payment => {
        assert.deepEqual(payment, { intentId, tenantId });
        return resolve(birth);
      },
    });
    const through = new Date();
    assert.ok(recovery);
    const page = await recovery.listEvents({ externalReference, resourceId: "pi_paid", from: new Date(+through - 60000), through });
    assert.deepEqual(page.events, []);
  });
  assert.deepEqual(calls, [
    "GET payment_intents/pi_open", "POST pi_open/cancel",
    "GET payment_intents/pi_paid", "GET v1/refunds", "POST v1/refunds",
    "GET payment_intents/pi_paid", "GET v1/events",
  ]);
  assert.equal(await resolve({ ...birth, account: { scope: "organization", connectionId: randomUUID() } }), undefined);
});

test("T-F4A-09 o poll concilia pelo vínculo gravado mesmo com uma porta padrão disponível", async () => {
  const { reconcileWebhookEvent } = await import("../src/modules/subscription-billing/webhooks/reconcile.service.js");
  const { InMemoryWebhookEventRepository } = await import("../src/modules/subscription-billing/webhooks/webhook-events.repository.js");
  const events = new InMemoryWebhookEventRepository();
  const reference = "patio:intent";
  await events.insertIfAbsent({
    provider: "stripe", externalEventId: "evt_history", externalReference: reference,
    externalResourceId: "pi_history", bodyDigest: "history", signatureOk: false,
  }, new Date());
  const calls: string[] = [];
  const port = (account: string) => ({
    async getCharge() {
      calls.push(account);
      return { status: "pending", raw: {} } as const;
    },
  }) as import("../src/modules/subscription-billing/providers/payment/payment-provider.port.js").PaymentProviderPort;
  const binding = { tenantId: "organization", intentId: "intent" };
  const deps = {
    events,
    refs: {} as import("../src/modules/subscription-billing/webhooks/statement-refs.repository.js").StatementRefRepository,
    settlement: {} as import("../src/modules/subscription-billing/statements/statement-settlement.service.js").StatementSettlementService,
    ports: {},
    patioPorts: { stripe: port("default") },
    impoundPayments: { async reconcileTrustedImpoundPayment() { return "pending_reconciliation" as const; } },
    resolveImpoundPaymentReference: async () => binding,
    resolvePatioPort: async (payment: typeof binding, provider: string) => {
      assert.deepEqual(payment, binding);
      assert.equal(provider, "stripe");
      return port("recorded");
    },
  };
  assert.equal(await reconcileWebhookEvent(deps, { provider: "stripe", externalEventId: "evt_history" }), "pending_reconciliation");
  assert.deepEqual(calls, ["recorded"]);
  await events.insertIfAbsent({
    provider: "stripe", externalEventId: "evt_missing", externalReference: reference,
    externalResourceId: "pi_history", bodyDigest: "missing", signatureOk: false,
  }, new Date());
  assert.equal(await reconcileWebhookEvent(
    { ...deps, resolvePatioPort: async () => undefined },
    { provider: "stripe", externalEventId: "evt_missing" },
  ), "pending_reconciliation");
  assert.deepEqual(calls, ["recorded"]);
});
