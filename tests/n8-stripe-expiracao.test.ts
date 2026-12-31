import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import { runPatioChargeDispatch } from "../src/modules/impound-payments/patio-charge.dispatch.js";
import { RlsPrismaImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment-prisma.repository.js";
import { PrismaPatioChargeRepository } from "../src/modules/impound-payments/patio-charge.prisma.js";
import { runBillingPollPending, type ChannelDeps } from "../src/modules/subscription-billing/outbox/channel.jobs.js";

import { runImpoundPaymentExpiry, type ImpoundExpiryPort } from "../src/modules/impound-payments/impound-payment.expiry.js";
import { InMemoryImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment.repository.js";
import { ImpoundPaymentService, ORGANIZATION_SCOPE_READER } from "../src/modules/impound-payments/impound-payment.service.js";
import { PAYMENT_METHODS, type PaymentMethod } from "../src/modules/impound-payments/impound-payment.types.js";
import type { ChargeLookup, PaymentProviderPort } from "../src/modules/subscription-billing/providers/payment/payment-provider.port.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const otherTenant = "10000000-0000-4000-8000-000000000002";
const processId = "20000000-0000-4000-8000-000000000001";
const actor = { tenantId, userId: "30000000-0000-4000-8000-000000000001", roles: [], permissions: [] };
const body = { payerName: "Pagador Sintético", payerDocument: "52998224725", methods: ["pix"] };
const firstKey = "40000000-0000-4000-8000-000000000001";
const secondKey = "40000000-0000-4000-8000-000000000002";

function scenario(port?: ImpoundExpiryPort, connectionMethods: readonly PaymentMethod[] = PAYMENT_METHODS) {
  let now = new Date("2026-12-26T10:00:00Z");
  const repo = new InMemoryImpoundPaymentRepository({
    processState: async () => ({ processStatus: "RELEASE_IN_PROGRESS", activeReleaseKind: "STANDARD", yardId: "50000000-0000-4000-8000-000000000001" }),
    findYardAccount: async () => ({ currency: "BRL", isActive: true, status: "active" }),
    settleableDue: async () => ({ dueCents: 1000, currency: "BRL", overAccruedUnreconciled: false }),
  });
  const service = new ImpoundPaymentService(repo, {
    resolve: async (ownerTenantId) => ({
      ok: true, provider: "stripe", methods: connectionMethods,
      account: { scope: "organization", connectionId: "60000000-0000-4000-8000-000000000001", ownerTenantId },
    }),
  }, { isEnabled: async () => true }, () => now, ORGANIZATION_SCOPE_READER, { get: async () => ({}) });

  return {
    repo,
    create: (clientActionId = firstKey, owner = tenantId, methods: readonly string[] = body.methods) =>
      service.create({ ...actor, tenantId: owner }, processId, { ...body, methods, clientActionId }),
    setTime: (value: Date) => { now = value; },
    sweep: () => runImpoundPaymentExpiry({ repo, resolvePort: async () => port }, tenantId, now),
  };
}

test("G1 recusa débito na intenção Stripe sem gravar intenção, referência ou fila", async () => {
  const { repo, create } = scenario();
  await assert.rejects(create(firstKey, tenantId, ["debit_card"]), {
    statusCode: 422, reason: "payment_methods_insufficient",
  });
  assert.deepEqual(await repo.listByProcess(tenantId, processId), []);
  assert.deepEqual(repo.allRefsForTests(), []);
  const replacement = await create();
  assert.deepEqual(replacement.methods, ["pix"]);
});

test("G1 conta Stripe com Pix e crédito cria intenção de crédito sem exigir débito", async () => {
  const { create } = scenario(undefined, ["pix", "credit_card"]);
  const intent = await create(firstKey, tenantId, ["credit_card"]);
  assert.deepEqual(intent.methods, ["credit_card"]);
});

function charge(status: ChargeLookup["status"], paidCents?: number): ChargeLookup {
  return { status, paidCents, raw: {} };
}

test("encerra a fila pendente no limite da validade e permite novo pedido com outra chave", async () => {
  const { repo, create, setTime, sweep } = scenario();
  const first = await create();
  const other = await create(firstKey, otherTenant);
  setTime(first.expiresAt);
  await sweep();

  assert.equal((await repo.findById(tenantId, first.id))?.status, "cancelled");
  assert.equal(repo.expiryOutboxForTests(first.id)?.status, "FAILED");
  assert.equal(repo.expiryOutboxForTests(first.id)?.code, "intent_expired");
  assert.equal((await repo.findById(otherTenant, other.id))?.status, "pending");
  assert.equal(repo.expiryOutboxForTests(other.id)?.status, "PENDING");
  assert.equal((await create()).id, first.id);
  assert.notEqual((await create(secondKey)).id, first.id);
});

test("reconsulta antes de cancelar, confirma depois e encerra a vigilância da referência", async () => {
  const calls: string[] = [];
  const { repo, create, setTime, sweep } = scenario({
    getCharge: async () => {
      calls.push("get");
      return charge(calls.length === 1 ? "pending" : "cancelled");
    },
    cancelCharge: async (chargeId) => {
      calls.push("cancel");
      return { chargeId, status: "cancelled" };
    },
  });
  const first = await create();
  repo.seedIntentForTests({ ...first, externalChargeId: "cs_first" });
  setTime(first.expiresAt);
  await sweep();

  assert.deepEqual(calls, ["get", "cancel", "get"]);
  assert.equal((await repo.findById(tenantId, first.id))?.status, "cancelled");
  assert.equal(repo.allRefsForTests().find((ref) => ref.intentId === first.id)?.watch, "none");
});

test("pagamento detectado na primeira reconsulta não é cancelado e conserva o 409", async () => {
  let cancellations = 0;
  const { repo, create, setTime, sweep } = scenario({
    getCharge: async () => charge("paid", 1000),
    cancelCharge: async (chargeId) => {
      cancellations += 1;
      return { chargeId, status: "cancelled" };
    },
  });
  const first = await create();
  repo.seedIntentForTests({ ...first, externalChargeId: "cs_paid" });
  setTime(first.expiresAt);
  await sweep();

  assert.equal(cancellations, 0);
  assert.equal((await repo.findById(tenantId, first.id))?.status, "cancel_requested");
  assert.equal((await repo.findById(tenantId, first.id))?.externalChargeId, "cs_paid");
  await assert.rejects(create(secondKey), { statusCode: 409, reason: "payment_already_pending" });
  assert.equal((await create()).id, first.id);
});

test("resultado do cancelamento por si só não confirma ausência de dinheiro", async () => {
  let reads = 0;
  const { repo, create, setTime, sweep } = scenario({
    getCharge: async () => ++reads === 1 ? charge("pending") : charge("cancelled", 1000),
    cancelCharge: async (chargeId) => ({ chargeId, status: "cancelled" }),
  });
  const first = await create();
  repo.seedIntentForTests({ ...first, externalChargeId: "cs_race" });
  setTime(first.expiresAt);
  await sweep();

  assert.equal(reads, 2);
  assert.equal((await repo.findById(tenantId, first.id))?.status, "cancel_requested");
});

test("indisponibilidade do provedor conserva o pedido e permite tentar na rodada seguinte", async () => {
  let available = false;
  const { repo, create, setTime, sweep } = scenario({
    getCharge: async () => {
      if (!available) throw new Error("indisponível");
      return charge("cancelled", 0);
    },
    cancelCharge: async () => assert.fail("uma cobrança já cancelada não deve receber novo cancelamento"),
  });
  const first = await create();
  repo.seedIntentForTests({ ...first, externalChargeId: "cs_retry" });
  setTime(first.expiresAt);
  await sweep();
  assert.equal((await repo.findById(tenantId, first.id))?.status, "cancel_requested");

  available = true;
  setTime(new Date(first.expiresAt.getTime() + 15 * 60_000));
  await sweep();
  assert.equal((await repo.findById(tenantId, first.id))?.status, "cancelled");
});

test("aguarda a posse da fila e reconsulta a cobrança gravada pelo despacho", async () => {
  const seen: string[] = [];
  const { repo, create, setTime, sweep } = scenario({
    getCharge: async (id) => {
      seen.push(id);
      return charge("cancelled");
    },
    cancelCharge: async () => assert.fail("uma cobrança já cancelada não deve receber novo cancelamento"),
  });
  const first = await create();
  repo.setExpiryOutboxForTests(first.id, "LEASED");
  setTime(first.expiresAt);
  await sweep();
  assert.equal((await repo.findById(tenantId, first.id))?.status, "cancel_requested");
  assert.deepEqual(seen, []);

  repo.seedIntentForTests({ ...(await repo.findById(tenantId, first.id))!, externalChargeId: "cs_dispatched" });
  repo.setExpiryOutboxForTests(first.id, "DONE");
  setTime(new Date(first.expiresAt.getTime() + 15 * 60_000));
  await sweep();
  assert.deepEqual(seen, ["cs_dispatched"]);
  assert.equal((await repo.findById(tenantId, first.id))?.status, "cancelled");
});

test("despacho encerra intenção vencida ou fora de pending sem chamar a rede", async () => {
  const now = new Date("2026-12-26T10:00:00Z");
  const id = "50000000-0000-4000-8000-000000000001";
  for (const [status, expiresAt] of [
    ["pending", now],
    ["cancel_requested", new Date(now.getTime() + 60_000)],
  ] as const) {
    let leaseGiven = false;
    const failureCodes: string[] = [];
    const tx = {
      $queryRaw: async (sql: TemplateStringsArray) => {
        const query = sql.join("?");
        if (query.includes("legacy_cutover_states")) return [];
        if (query.includes("SELECT DISTINCT")) return leaseGiven ? [] : [{ tenant_id: tenantId }];
        if (query.includes("RETURNING id")) {
          leaseGiven = true;
          return [{
            id, tenant_id: tenantId, ledger_id: id, attempts: 1, kind: "patio_charge_create",
            status: "LEASED", reference: id, next_attempt_at: now, lease_until: now, last_error_code: null,
          }];
        }
        return [{
          intent_id: id, provider: "stripe", amount_cents: 1000, external_reference: id, tariff_payment_method: "pix",
          charge_business_at: now, payer_name: "Pagador Sintético", payer_document: "52998224725", status, expires_at: expiresAt,
        }];
      },
      $executeRaw: async (sql: TemplateStringsArray, ...parameters: unknown[]) => {
        if (sql.join("?").includes("last_error_code = ?")) failureCodes.push(String(parameters[0]));
        return 1;
      },
    };
    const client = { ...tx, $transaction: <T>(work: (executor: typeof tx) => Promise<T>) => work(tx) };
    const repo = new PrismaPatioChargeRepository(client as unknown as PrismaClient);
    const networkCalls: string[] = [];
    const provider = {
      async ensureCustomer() {
        networkCalls.push("ensureCustomer");
        return { customerId: "synthetic" };
      },
      async createCharge() {
        networkCalls.push("createCharge");
        return { chargeId: "synthetic", status: "pending" };
      },
    } as unknown as PaymentProviderPort;

    const result = await runPatioChargeDispatch({ repo, ports: { stripe: provider }, now: () => now });
    assert.deepEqual(networkCalls, []);
    assert.deepEqual(failureCodes, ["intent_expired"]);
    assert.equal(result.outcomes.failed, 1);
    assert.equal(result.outcomes.retry, 0);
  }
});

test("poll-pending executa a expiração por organização e continua as outras pernas após uma falha", async () => {
  const now = new Date("2026-12-26T10:00:00Z");
  const expiryVisits: string[] = [];
  const otherLegs: string[] = [];
  const deps = {
    now: () => now,
    listTenantIds: async () => [tenantId, otherTenant],
    expireImpoundPayments: async (owner: string, at: Date) => {
      assert.equal(at, now);
      expiryVisits.push(owner);
      if (owner === tenantId) throw new Error("DB indisponível");
    },
    events: { listStale: async () => { otherLegs.push("events"); return []; } },
    refs: { listWithCharge: async () => { otherLegs.push("charges"); return []; } },
  } as unknown as ChannelDeps;

  const result = await runBillingPollPending(deps);
  assert.deepEqual(expiryVisits, [tenantId, otherTenant]);
  assert.deepEqual(otherLegs, ["events", "charges"]);
  assert.deepEqual(result.failures.map((failure) => failure.tenantId), [tenantId]);
});

test("persistência Prisma fecha a linha PENDING na transação que cancela a intenção", async () => {
  const now = new Date("2026-12-26T10:00:00Z");
  const id = "50000000-0000-4000-8000-000000000001";
  let intent = {
    id, tenant_id: tenantId, process_id: processId, status: "pending", cancel_reason: null,
    expires_at: now, updated_at: now, amount: 10, paid_amount: 0, applied_amount: 0, held_amount: 0, refunded_amount: 0,
    settled_charge_ids: [], payment_connection_id: "synthetic",
  };
  const queue = { status: "PENDING", last_error_code: null as string | null };
  let transaction = 0;
  const writes: number[] = [];
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async (sql: TemplateStringsArray) => sql.join("?").includes("FROM vehicle_direct_charge_outbox")
      ? [] // esta intenção nunca teve cobrança direta
      : sql.join("?").includes("FROM patio_charge_outbox")
      ? [{ status: queue.status, attempts: 0 }]
      : [{ status: "RELEASE_IN_PROGRESS", tenant_id: tenantId }],
    impoundPaymentIntent: {
      findMany: async () => [intent],
      findFirst: async () => intent,
      update: async ({ data }: { data: Partial<typeof intent> }) => (intent = { ...intent, ...data }),
      updateMany: async ({ data }: { data: Partial<typeof intent> }) => {
        writes.push(transaction);
        intent = { ...intent, ...data };
        return { count: 1 };
      },
    },
    patioChargeOutbox: {
      updateMany: async ({ where, data }: {
        where: { tenant_id: string; status: string; ledger: { intent_id: string } };
        data: typeof queue;
      }) => {
        assert.equal(where.tenant_id, tenantId);
        assert.equal(where.ledger.intent_id, id);
        assert.equal(where.status, "PENDING");
        writes.push(transaction);
        Object.assign(queue, data);
        return { count: 1 };
      },
    },
    impoundPaymentRef: { update: async () => undefined },
  };
  const client = {
    $transaction: <T>(work: (executor: typeof tx) => Promise<T>) => {
      transaction += 1;
      return work(tx);
    },
  };
  const repo = new RlsPrismaImpoundPaymentRepository(client as unknown as PrismaClient);
  await runImpoundPaymentExpiry({ repo, resolvePort: async () => undefined }, tenantId, now);

  assert.equal(intent.status, "cancelled");
  assert.equal(queue.status, "FAILED");
  assert.equal(queue.last_error_code, "intent_expired");
  assert.deepEqual(writes, [2, 2]);
});

test("recupera por referência uma cobrança cujo ID não foi gravado", async () => {
  const queries: string[] = [];
  const { repo, create, setTime, sweep } = scenario({
    listChargesByExternalReference: async (ref) => {
      queries.push(ref);
      return [{ chargeId: "cs_recovered", status: "paid", amountCents: 1000, createdAt: "2026-12-26T10:01:00Z" }];
    },
    getCharge: async (id) => {
      queries.push(id);
      return charge("paid", 1000);
    },
    cancelCharge: async () => assert.fail("cobrança recuperada já foi paga"),
  });
  const first = await create();
  repo.setExpiryOutboxForTests(first.id, "FAILED");
  setTime(first.expiresAt);
  await sweep();
  assert.equal((await repo.findById(tenantId, first.id))?.externalChargeId, "cs_recovered");
  assert.equal(repo.allRefsForTests().find((ref) => ref.intentId === first.id)?.externalChargeId, "cs_recovered");

  setTime(new Date(first.expiresAt.getTime() + 15 * 60_000));
  await sweep();
  assert.deepEqual(queries, [`patio:${first.id}`, "cs_recovered"]);
  assert.equal((await repo.findById(tenantId, first.id))?.status, "cancel_requested");
});

test("persistência Prisma aguarda reserva LEASED antes de cancelar", async () => {
  const now = new Date("2026-12-26T10:00:00Z");
  const id = "50000000-0000-4000-8000-000000000001";
  let intent = {
    id, tenant_id: tenantId, process_id: processId, status: "pending", cancel_reason: null,
    expires_at: now, updated_at: now, amount: 10, paid_amount: 0, applied_amount: 0, held_amount: 0, refunded_amount: 0,
    settled_charge_ids: [], payment_connection_id: "synthetic",
  };
  const queue = { status: "LEASED", last_error_code: null as string | null };
  let transaction = 0;
  const writes: number[] = [];
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async (sql: TemplateStringsArray) => sql.join("?").includes("FROM vehicle_direct_charge_outbox")
      ? [] // esta intenção nunca teve cobrança direta
      : sql.join("?").includes("FROM patio_charge_outbox")
      ? [{ status: queue.status, attempts: 0 }]
      : [{ status: "RELEASE_IN_PROGRESS", tenant_id: tenantId }],
    impoundPaymentIntent: {
      findMany: async () => [intent],
      findFirst: async () => intent,
      update: async ({ data }: { data: Partial<typeof intent> }) => (intent = { ...intent, ...data }),
      updateMany: async ({ data }: { data: Partial<typeof intent> }) => {
        writes.push(transaction);
        intent = { ...intent, ...data };
        return { count: 1 };
      },
    },
    patioChargeOutbox: {
      updateMany: async ({ where, data }: {
        where: { tenant_id: string; status: string; ledger: { intent_id: string } };
        data: typeof queue;
      }) => {
        assert.equal(where.tenant_id, tenantId);
        assert.equal(where.ledger.intent_id, id);
        assert.equal(where.status, "PENDING");
        writes.push(transaction);
        if (queue.status === where.status) Object.assign(queue, data);
        return { count: 1 };
      },
    },
    impoundPaymentRef: { update: async () => undefined },
  };
  const client = {
    $transaction: <T>(work: (executor: typeof tx) => Promise<T>) => {
      transaction += 1;
      return work(tx);
    },
  };
  const repo = new RlsPrismaImpoundPaymentRepository(client as unknown as PrismaClient);
  await runImpoundPaymentExpiry({ repo, resolvePort: async () => undefined }, tenantId, now);

  assert.equal(intent.status, "cancel_requested");
  assert.equal(queue.status, "LEASED");
  assert.equal(queue.last_error_code, null);
  assert.deepEqual(writes, [2]);
});

test("despacho não cria cobrança quando a validade termina durante a resolução do cliente", async () => {
  const now = new Date("2026-12-26T10:00:00Z");
  const id = "50000000-0000-4000-8000-000000000001";
  let current = now;
  for (const [status, expiresAt] of [["pending", new Date(now.getTime() + 60_000)]] as const) {
    let leaseGiven = false;
    const failureCodes: string[] = [];
    const tx = {
      $queryRaw: async (sql: TemplateStringsArray) => {
        const query = sql.join("?");
        if (query.includes("legacy_cutover_states")) return [];
        if (query.includes("SELECT DISTINCT")) return leaseGiven ? [] : [{ tenant_id: tenantId }];
        if (query.includes("RETURNING id")) {
          leaseGiven = true;
          return [{
            id, tenant_id: tenantId, ledger_id: id, attempts: 1, kind: "patio_charge_create",
            status: "LEASED", reference: id, next_attempt_at: now, lease_until: now, last_error_code: null,
          }];
        }
        return [{
          intent_id: id, provider: "stripe", amount_cents: 1000, external_reference: id, tariff_payment_method: "pix",
          charge_business_at: now, payer_name: "Pagador Sintético", payer_document: "52998224725", status, expires_at: expiresAt,
        }];
      },
      $executeRaw: async (sql: TemplateStringsArray, ...parameters: unknown[]) => {
        if (sql.join("?").includes("last_error_code = ?")) failureCodes.push(String(parameters[0]));
        return 1;
      },
    };
    const client = { ...tx, $transaction: <T>(work: (executor: typeof tx) => Promise<T>) => work(tx) };
    const repo = new PrismaPatioChargeRepository(client as unknown as PrismaClient);
    const networkCalls: string[] = [];
    const provider = {
      async ensureCustomer() {
        networkCalls.push("ensureCustomer");
        current = expiresAt;
        return { customerId: "synthetic" };
      },
      async createCharge() {
        networkCalls.push("createCharge");
        return { chargeId: "synthetic", status: "pending" };
      },
    } as unknown as PaymentProviderPort;

    const result = await runPatioChargeDispatch({ repo, ports: { stripe: provider }, now: () => current });
    assert.deepEqual(networkCalls, ["ensureCustomer"]);
    assert.deepEqual(failureCodes, ["intent_expired"]);
    assert.equal(result.outcomes.failed, 1);
    assert.equal(result.outcomes.retry, 0);
  }
});
