import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { runImpoundPaymentExpiry } from "../src/modules/impound-payments/impound-payment.expiry.js";
import { InMemoryImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment.repository.js";
import {
  ImpoundPaymentService,
  ORGANIZATION_SCOPE_READER,
  type ImpoundProcessScopePort,
  type ImpoundPaymentPorts,
  resetImpoundPaymentRuntimeForTests,
} from "../src/modules/impound-payments/impound-payment.service.js";
import {
  PAYMENT_METHODS,
  type ImpoundLedgerInputsPort,
  type ImpoundPaymentActorContext,
  type PaymentConnectionPort,
} from "../src/modules/impound-payments/impound-payment.types.js";
import { calculatePayoutPlan } from "../src/modules/payouts/payout-allocation.engine.js";

// B-LEG-M03-05a — fatia 05a (domínio + banco da cobrança on-line da taxa de pátio). Ambiente [SB]: tudo em memória.
// Alvos do plano §Tabela de entrega: T-01 (M-01), T-02 (M-06), T-05 (M-03), T-08 parcial (sem leitor → 503),
// T-16 (devido zero) e T-17 (M-04). Idempotência: (tenant, ator, client_action_id) espelha o fluxo 017.

test("G-01 · Prisma só cancela o Checkout anterior e reemite com o canal ligado", async () => {
  const repository = fakeRepository(IN_RELEASE);
  const user = actor(randomUUID());
  const processId = randomUUID();
  const connectionId = randomUUID();
  const connection: PaymentConnectionPort = {
    resolve: async tenantId => ({
      ok: true, provider: "stripe", methods: PAYMENT_METHODS,
      account: { scope: "organization", connectionId, ownerTenantId: tenantId },
    }),
  };
  const makeService = (ports: ImpoundPaymentPorts = {}) => new ImpoundPaymentService(
    repository, connection, OPEN, undefined, ORGANIZATION_SCOPE_READER, ORG_PROCESS,
    LEDGER, undefined, undefined, ports.resolveCancellation,
  );
  const original = await makeService().create(user, processId, { ...BODY, methods: ["pix"] });
  const previous = { ...original, externalChargeId: "cs_test" };
  repository.seedIntentForTests(previous);

  // Executa a função de composição de produção com as fronteiras de banco e provedor substituídas em memória.
  const servicePath = new URL("../src/modules/impound-payments/impound-payment.service.ts", import.meta.url);
  const source = ts.createSourceFile(servicePath.pathname, readFileSync(servicePath, "utf8"), ts.ScriptTarget.Latest, true);
  const factory = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "createPrismaImpoundPaymentService");
  assert.ok(factory, "a composição Prisma precisa existir");
  const compiled = ts.transpileModule(factory.getText(source), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const flags = { BILLING_PROVIDERS_ENABLED: false };
  const build = new Function("require", "buildPrismaImpoundPaymentService", "env", compiled + String.fromCharCode(10) + "return createPrismaImpoundPaymentService();");
  let providerCalls = 0;
  let cancelled = false;
  const createPrismaImpoundLedgerInputs = () => LEDGER;
  const service: ImpoundPaymentService = await build((specifier: string) => {
    if (specifier === "../../database/prisma.js") return { prisma: {} };
    if (specifier === "./impound-payment-ledger-inputs.prisma.js") return { createPrismaImpoundLedgerInputs };
    assert.equal(specifier, "../subscription-billing/outbox/channel.runtime.js");
    return {
      resolvePatioReissueCancellation: async (intent: typeof previous) => {
        assert.equal(intent.id, previous.id);
        assert.equal(intent.externalChargeId, previous.externalChargeId);
        return {
          getCharge: async () => {
            providerCalls++;
            return { status: cancelled ? "cancelled" : "pending", paidCents: 0, raw: {} };
          },
          cancelCharge: async (chargeId: string) => {
            providerCalls++;
            cancelled = true;
            return { chargeId, status: "cancelled" };
          },
        };
      },
    };
  }, (_client: unknown, ports: ImpoundPaymentPorts) => {
    assert.equal(ports.ledgerInputsInTransaction, createPrismaImpoundLedgerInputs, "a composição lê o livro na transação");
    return makeService(ports);
  }, flags);

  const reissue = (body: typeof BODY & { intentId: string; clientActionId: string }) =>
    service.create(user, processId, { ...body, methods: ["pix"] }, true);
  await assert.rejects(reissue({ ...BODY, intentId: previous.id, clientActionId: "reemitir" }), {
    statusCode: 409, reason: "cancellation_unconfirmed",
  });
  assert.deepEqual(repository.allIntentsForTests(), [previous]);
  assert.equal(repository.outboxForTests().length, 1);
  assert.equal(providerCalls, 0);
  flags.BILLING_PROVIDERS_ENABLED = true;
  const replacement = await reissue({ ...BODY, intentId: previous.id, clientActionId: "reemitir" });
  assert.notEqual(replacement.id, previous.id);
  assert.equal(cancelled, true);
  assert.deepEqual(repository.allIntentsForTests().map(row => row.status), ["cancelled", "pending"]);
  assert.equal(repository.outboxForTests().length, 2);
});


test("T-04 · Stripe confirma antes da troca, serializa pedidos e preserva histórico", async () => {
  const repository = fakeRepository(IN_RELEASE);
  const user = actor(randomUUID());
  const processId = randomUUID();
  const connectionId = randomUUID();
  let mode = "timeout";
  let calls = 0;
  const service = new ImpoundPaymentService(repository, {
    resolve: async tenantId => ({ ok: true, provider: "stripe", methods: PAYMENT_METHODS,
      account: { scope: "organization", connectionId, ownerTenantId: tenantId } }),
  }, OPEN, undefined, ORGANIZATION_SCOPE_READER, ORG_PROCESS, LEDGER, undefined, undefined, async () => ({
    async getCharge() {
      calls++;
      return { status: mode === "confirmed" ? "cancelled" : "pending", paidCents: 0, raw: {} };
    },
    async cancelCharge(chargeId) {
      if (mode === "timeout") throw new Error("timeout");
      if (mode === "success") mode = "confirmed";
      return { chargeId, status: "cancelled" };
    },
  }));
  const first = await service.create(user, processId, BODY);
  const prior = { ...first, externalChargeId: "cs_test" };
  repository.seedIntentForTests(prior);
  const issue = (clientActionId: string) => service.create(user, processId, { ...BODY, methods: ["pix"], intentId: first.id, clientActionId }, true);
  for (mode of ["timeout", "ambiguous"]) {
    assert.equal(await reasonOf(issue("retry")), "cancellation_unconfirmed");
    const [current] = repository.allIntentsForTests();
    assert.deepEqual(repository.allIntentsForTests(), [{
      ...prior, status: "cancel_requested", cancelReason: "cancel", updatedAt: current!.updatedAt,
    }]);
    assert.equal(repository.outboxForTests().length, 1);
  }
  repository.seedIntentForTests({ ...prior, status: "funds_held", heldCents: 100 });
  const before = calls;
  assert.equal(await reasonOf(service.create(user, processId, {
    ...BODY, intentId: first.id, clientActionId: "boleto", methods: ["boleto"],
  }, true)), "payment_methods_insufficient");
  assert.equal(await reasonOf(issue("retry")), "held_funds_pending");
  assert.equal(calls, before);
  repository.seedIntentForTests(prior);
  mode = "success";
  const keys = ["retry", "other"];
  const results = await Promise.allSettled(keys.map(issue));
  const won = results.findIndex(result => result.status === "fulfilled");
  const winner = results[won];
  const loser = results[1 - won];
  assert.equal(winner?.status, "fulfilled");
  assert.equal(loser?.status, "rejected");
  assert.equal(loser.reason.reason, "cancellation_unconfirmed");
  assert.notEqual(winner.value.id, prior.id);
  assert.deepEqual(await issue(keys[won]!), winner.value);
  assert.deepEqual(repository.allIntentsForTests().map(row => row.status), ["cancelled", "pending"]);
  assert.equal(repository.outboxForTests().length, 2);
  assert.deepEqual(repository.allRefsForTests().map(ref => ref.watch), ["none", "open"]);
});

test("T-04 · fila durável recusa a substituta sem livro antes do cancelamento", async () => {
  const repository = fakeRepository(IN_RELEASE);
  const actorContext = actor(randomUUID());
  const processId = randomUUID();
  const connectionId = randomUUID();
  const { assertDurableLedger } = await import("../src/modules/impound-payments/impound-payment-prisma.repository.js");
  const original = { ...BODY, methods: ["pix"] };
  const connection: PaymentConnectionPort = {
    resolve: async tenantId => ({
      ok: true, provider: "stripe", methods: PAYMENT_METHODS,
      account: { scope: "organization", ownerTenantId: tenantId, connectionId },
    }),
  };
  let providerCalls = 0;
  const service = new ImpoundPaymentService(
    repository, connection, OPEN, undefined, ORGANIZATION_SCOPE_READER, ORG_PROCESS,
    undefined, undefined, undefined, async () => {
      providerCalls++;
      return {
        getCharge: async () => ({ status: "pending", raw: {} }),
        cancelCharge: async chargeId => ({ chargeId, status: "cancelled" }),
      };
    },
  );
  const prior = { ...await service.create(actorContext, processId, original), externalChargeId: "cs_previous" };
  repository.seedIntentForTests(prior);
  const lock = repository.withProcessLock.bind(repository);
  repository.withProcessLock = (tenant, process, work) => lock(tenant, process, scope => work({
    ...scope,
    validateEnqueue: assertDurableLedger,
    async enqueue(line) {
      assertDurableLedger(line.ledgers);
      await scope.enqueue(line);
    },
  }));
  const refs = repository.allRefsForTests();
  await assert.rejects(service.create(actorContext, processId, {
    ...original, intentId: prior.id, clientActionId: "missing-ledger",
  }, true), { statusCode: 422, reason: "ledger_inputs_unset" });
  assert.throws(() => assertDurableLedger([]), { statusCode: 422, reason: "channel_disabled" }, "a fila durável segue recusando linha sem livro");
  assert.equal(providerCalls, 0);
  assert.deepEqual(repository.allIntentsForTests(), [prior]);
  assert.deepEqual(repository.allRefsForTests(), refs);
  assert.equal(repository.outboxForTests().length, 1);
});

test("T-04 · livro recusado preserva a cobrança no provedor e no ERP", async () => {
  const repository = fakeRepository(IN_RELEASE);
  const user = actor(randomUUID());
  const processId = randomUUID();
  const connectionId = randomUUID();
  const connection: PaymentConnectionPort = {
    resolve: async tenantId => ({ ok: true, provider: "stripe", methods: PAYMENT_METHODS,
      account: { scope: "organization", connectionId, ownerTenantId: tenantId } }),
  };
  const issuer = new ImpoundPaymentService(repository, connection, OPEN, undefined, ORGANIZATION_SCOPE_READER, ORG_PROCESS);
  const original = await issuer.create(user, processId, { ...BODY, methods: ["pix"] });
  const prior = { ...original, externalChargeId: "cs_test" };
  repository.seedIntentForTests(prior);
  let cancellations = 0;
  const reissuer = new ImpoundPaymentService(
    repository, connection, OPEN, undefined, ORGANIZATION_SCOPE_READER, ORG_PROCESS,
    { resolve: async () => ({ ok: false, reason: "provider_tariff_not_configured" }) },
    undefined, undefined, async () => ({
      getCharge: async () => ({ status: cancellations === 0 ? "pending" : "cancelled", paidCents: 0, raw: {} }),
      cancelCharge: async chargeId => {
        cancellations++;
        return { chargeId, status: "cancelled" };
      },
    }),
  );
  const priorRefs = repository.allRefsForTests();
  assert.equal(await reasonOf(reissuer.create(user, processId, {
    ...BODY, methods: ["pix"], intentId: prior.id, clientActionId: "rejected-ledger",
  }, true)), "provider_tariff_not_configured");
  assert.equal(cancellations, 0, "a cobrança anterior deve continuar pagável no Stripe");
  assert.deepEqual(repository.allIntentsForTests(), [prior]);
  assert.deepEqual(repository.allRefsForTests(), priorRefs);
  assert.equal(repository.outboxForTests().length, 1);
});

for (const failure of ["after_expire", "confirmation", "queue", "paid_in_race"] as const) {
  const expected = failure === "paid_in_race" ? "pagamento concorrente impede a troca" : "retomada conserva uma única reemissão";
  test(`T-04 · ${failure}: ${expected}`, async () => {
    const repository = fakeRepository(IN_RELEASE);
    const user = actor(randomUUID());
    const processId = randomUUID();
    const connectionId = randomUUID();
    const now = new Date("2026-12-29T12:00:00Z");
    let remote: "pending" | "cancelled" | "paid" = "pending";
    let cancellations = 0;
    let inject = false;
    const port = {
      async getCharge() {
        if (remote === "cancelled" && inject && failure === "confirmation") {
          inject = false;
          throw new Error("confirmation unavailable");
        }
        return { status: remote, paidCents: remote === "paid" ? 35_000 : 0, raw: {} };
      },
      async cancelCharge(chargeId: string) {
        if (failure === "paid_in_race") {
          remote = "paid";
          throw new Error("Checkout completed before expiration");
        }
        remote = "cancelled";
        cancellations++;
        if (inject && failure === "after_expire") {
          inject = false;
          throw new Error("response lost after expiration");
        }
        return { chargeId, status: "cancelled" as const };
      },
    };
    const lock = repository.withProcessLock.bind(repository);
    repository.withProcessLock = (tenant, process, work) => lock(tenant, process, scope => work({
      ...scope,
      async enqueue(line) {
        // A gravação é ensaiada antes de falar com o provedor; a falha aqui é a da gravação real, depois do cancelamento.
        if (inject && failure === "queue" && remote === "cancelled") {
          inject = false;
          throw new Error("queue unavailable");
        }
        await scope.enqueue(line);
      },
    }));
    const service = new ImpoundPaymentService(repository, {
      resolve: async tenantId => ({ ok: true, provider: "stripe", methods: PAYMENT_METHODS,
        account: { scope: "organization", connectionId, ownerTenantId: tenantId } }),
    }, OPEN, () => now, ORGANIZATION_SCOPE_READER, ORG_PROCESS, LEDGER, undefined, undefined, async () => port);
    const original = await service.create(user, processId, { ...BODY, methods: ["pix"] });
    repository.seedIntentForTests({ ...original, externalChargeId: "cs_test" });
    const issue = () => service.create(user, processId, {
      ...BODY, methods: ["pix"], intentId: original.id, clientActionId: "recovery",
    }, true);

    inject = true;
    await assert.rejects(issue(), failure === "queue" ? /queue unavailable/ : /Cancellation was not confirmed/);
    assert.equal(repository.allIntentsForTests()[0]?.status, "cancel_requested");
    assert.equal(repository.allIntentsForTests().length, 1);
    assert.equal(repository.outboxForTests().length, 1);

    const recover = () => runImpoundPaymentExpiry({ repo: repository, resolvePort: async () => port },
      user.tenantId, new Date(+now + 5 * 60_000));
    if (failure === "paid_in_race") {
      await recover();
      await assert.rejects(issue(), /Cancellation was not confirmed/);
      assert.equal(remote, "paid");
      assert.equal(cancellations, 0);
      assert.deepEqual(repository.allIntentsForTests().map(row => row.status), ["cancel_requested"]);
      assert.deepEqual(repository.allRefsForTests().map(ref => ref.watch), ["open"]);
      assert.equal(repository.outboxForTests().length, 1);
      return;
    }
    assert.equal(remote, "cancelled");
    if (failure !== "queue") {
      await recover();
      await recover();
      assert.equal(repository.allIntentsForTests()[0]?.status, "cancelled");
    }
    const replacement = await issue();
    assert.equal((await issue()).id, replacement.id);
    assert.deepEqual(repository.allIntentsForTests().map(row => row.status), ["cancelled", "pending"]);
    assert.deepEqual(repository.allRefsForTests().map(ref => ref.watch), ["none", "open"]);
    assert.equal(repository.outboxForTests().length, 2);
    assert.equal(cancellations, 1);
  });
}

const CPF = "529.982.247-25";
const BODY = { payerName: "Maria da Silva", payerDocument: CPF };
const OPEN = { isEnabled: async () => true };
const ORG_PROCESS: ImpoundProcessScopePort = { get: async () => ({}) };
// O livro da cobrança: a reemissão só troca a cobrança quando o rateio está resolvido.
const LEDGER: ImpoundLedgerInputsPort = {
  async resolve(input) {
    const plan = calculatePayoutPlan({
      serviceDueCents: BigInt(input.serviceDueCents), gatewayFeeCents: 0n, invoiceRate: "20", municipalRate: "0",
      platformMarginRate: "2.5", yardActive: true, profileShares: [], rule: null,
    });
    const managerAmountCents = Number(plan.allocations.reduce((sum, part) => part.kind === "RESIDUAL" ? sum + part.amountCents : sum, 0n));
    return {
      ok: true,
      payout: { yardActive: true, rule: null, plan },
      value: {
        yardId: input.yardId,
        serviceDueCents: input.serviceDueCents,
        platformMarginPercentage: "2.5",
        yardAmountCents: input.serviceDueCents - managerAmountCents,
        managerAmountCents,
        yardRecipientRef: "yard:server",
        managerRecipientRef: "manager:server",
        platformRecipientRef: "PLATFORM_MARGIN",
        tariff: {
          id: "3f0c1b52-6b1e-4c7a-9d53-0a4f5b8f2c11", provider: "stripe", currency: "BRL", paymentMethod: "pix",
          cardRegion: "not_applicable", installmentCount: 0, fixedFeeCents: 100, percentageRateMicros: 0,
          calculationRule: "gross_up_minimum_net_v1", effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
          createdBy: null, createdAt: new Date("2026-01-01T00:00:00.000Z"),
        },
        chargeBusinessAt: input.at,
      },
    };
  },
};

function actor(tenantId: string): ImpoundPaymentActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: [] };
}

function orgPort(methods = PAYMENT_METHODS): PaymentConnectionPort {
  const connectionId = randomUUID();
  return { resolve: async (tenantId) => ({ ok: true, account: { scope: "organization", connectionId, ownerTenantId: tenantId }, provider: "asaas", methods }) };
}

async function reasonOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "resolved";
  } catch (error) {
    return (error as { reason?: string }).reason ?? String(error);
  }
}

function resetAll(): void {
  resetImpoundPaymentRuntimeForTests();
}

const IN_RELEASE = { processStatus: "RELEASE_IN_PROGRESS", activeReleaseKind: "STANDARD" as const };

function fakeRepository(state: { processStatus: string; activeReleaseKind?: "STANDARD" | "FOR_REPAIR" } | undefined, dueCents = 35_000) {
  const yardId = randomUUID();
  return new InMemoryImpoundPaymentRepository({
    findYardAccount: async () => ({ status: "active", isActive: true, currency: "BRL" }),
    processState: async () => state && { ...state, yardId },
    settleableDue: async () => ({ dueCents, overAccruedUnreconciled: false, currency: "BRL" }),
  });
}

function ownedService(
  repository: InMemoryImpoundPaymentRepository,
  port: PaymentConnectionPort = orgPort(),
): ImpoundPaymentService {
  return new ImpoundPaymentService(repository, port, OPEN, undefined, ORGANIZATION_SCOPE_READER, ORG_PROCESS);
}

test("T-01 · total BRL ignora body: campos forjados (valor, moeda, organização) → 400 unknown_field; o valor nasce SÓ do ledger", async () => {
  resetAll();
  const tenantId = randomUUID();
  const repository = fakeRepository(IN_RELEASE, 35_000);
  const service = ownedService(repository);

  for (const forged of [
    { ...BODY, amountCents: 1 },
    { ...BODY, currency: "USD" },
    { ...BODY, tenant_id: randomUUID() },
  ]) {
    assert.equal(await reasonOf(service.create(actor(tenantId), randomUUID(), forged)), "unknown_field", JSON.stringify(forged));
  }
  assert.equal(repository.allIntentsForTests().length, 0, "corpo forjado gravou intenção");
  assert.equal(repository.outboxForTests().length, 0, "corpo forjado entrou na fila");

  const intent = await service.create(actor(tenantId), randomUUID(), BODY);
  assert.equal(intent.amountCents, 35_000, "o valor deriva do ledger (dueCents), nunca do corpo");
  assert.equal(intent.currency, "BRL");
  assert.equal(intent.status, "pending");
});

test("T-02 · replay idempotente: mesma chave no mesmo processo devolve a intenção original com 1 linha de fila; outro ator gera nova; outra chave em outro processo → 409", async () => {
  resetAll();
  const tenantId = randomUUID();
  const processId = "f1221608-abcd-4ab2-87ef-5b7134027cad";
  const repository = fakeRepository(IN_RELEASE);
  const service = ownedService(repository);
  const theActor = actor(tenantId);

  const first = await service.create(theActor, processId, { ...BODY, clientActionId: "op-0001" });
  assert.equal(first.status, "pending");
  const replay = await service.create(theActor, processId.toUpperCase(), { ...BODY, clientActionId: "op-0001" });
  assert.equal(replay.id, first.id, "replay não devolveu a intenção original");
  assert.equal(repository.outboxForTests().length, 1, "replay não pode enfileirar de novo");
  assert.equal(repository.allRefsForTests().length, 1);

  // Mesma chave, outro processo → recusa ANTES de qualquer escrita (idempotência cross-process).
  const otherProcess = randomUUID();
  assert.equal(await reasonOf(service.create(theActor, otherProcess, { ...BODY, clientActionId: "op-0001" })), "client_action_id_reused");
  assert.equal(repository.outboxForTests().length, 1);

  // Outro ator (mesma organização) + mesma chave + outro processo → chave composta distinta, nasce novo intent.
  const otherActor = actor(tenantId);
  const second = await service.create(otherActor, otherProcess, { ...BODY, clientActionId: "op-0001" });
  assert.notEqual(second.id, first.id, "outro ator não pode reaproveitar a chave do primeiro");
  assert.equal(repository.outboxForTests().length, 2);
});

test("T-05 · isolamento multi-tenant: conexão de OUTRA organização → 422 payment_connection_not_owned e nada gravado", async () => {
  resetAll();
  const tenantId = randomUUID();
  const foreign = randomUUID();
  const repository = fakeRepository(IN_RELEASE);
  const port: PaymentConnectionPort = {
    resolve: async () => ({ ok: true, account: { scope: "organization", connectionId: randomUUID(), ownerTenantId: foreign }, provider: "asaas", methods: PAYMENT_METHODS }),
  };
  const service = ownedService(repository, port);
  assert.equal(await reasonOf(service.create(actor(tenantId), randomUUID(), BODY)), "payment_connection_not_owned");
  assert.equal(repository.allIntentsForTests().length, 0, "a intenção nasceu na conta de outra organização");
  assert.equal(repository.outboxForTests().length, 0);
});

test("T-08 · permissões (parcial): sem o leitor de recorte montado no serviço → 503 scope_reader_unavailable, falha fechada", async () => {
  resetAll();
  const repository = fakeRepository(IN_RELEASE);
  const service = new ImpoundPaymentService(repository, orgPort(), OPEN, undefined);
  assert.equal(await reasonOf(service.create(actor(randomUUID()), randomUUID(), BODY)), "scope_reader_unavailable");
  assert.equal(repository.allIntentsForTests().length, 0);
  assert.equal(repository.outboxForTests().length, 0);
});

test("T-16 · devido zero: sem débito → 422 nothing_due, nada gravado", async () => {
  resetAll();
  const repository = fakeRepository(IN_RELEASE, 0);
  const service = ownedService(repository);
  assert.equal(await reasonOf(service.create(actor(randomUUID()), randomUUID(), BODY)), "nothing_due");
  assert.equal(repository.allIntentsForTests().length, 0);
  assert.equal(repository.outboxForTests().length, 0);
});

test("T-17 · métodos obrigatórios: conta sem os três meios → 422 payment_methods_insufficient, nada gravado", async () => {
  resetAll();
  const repository = fakeRepository(IN_RELEASE);
  const service = ownedService(repository, orgPort(["pix", "credit_card"]));
  assert.equal(await reasonOf(service.create(actor(randomUUID()), randomUUID(), BODY)), "payment_methods_insufficient");
  assert.equal(repository.allIntentsForTests().length, 0);
  assert.equal(repository.outboxForTests().length, 0);
});