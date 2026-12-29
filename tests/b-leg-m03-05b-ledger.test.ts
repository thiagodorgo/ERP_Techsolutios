import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { BillingHttpRequest, BillingHttpResponse } from "../src/modules/subscription-billing/providers/http/billing-http.client.js";
import { StripePaymentAdapter } from "../src/modules/subscription-billing/providers/payment/stripe/stripe.adapter.js";

// B-LEG-M03-05 — fatia 05b-1-R2. CA-05B-5: a tarifa real ausente na reconsulta do Stripe NÃO vira zero (A-SERP-06,
// PERGUNTA-DONO-05b-3 segue aberta). E, sem banco, a trava da emenda 05b-R2-2112 no serviço: a porta de entradas do livro
// só é chamada com UM meio; com 2 ou 3, nenhum retrato vai à fila (PERGUNTA-DONO-05b-1 aberta).

class FakeHttpClient {
  readonly requests: BillingHttpRequest[] = [];

  constructor(private readonly intent: Record<string, unknown>) {}

  async request(input: BillingHttpRequest): Promise<BillingHttpResponse> {
    this.requests.push(input);
    const intent = this.intent;
    return {
      status: 200,
      headers: {},
      async json<T>() {
        return intent as T;
      },
      async text() {
        return JSON.stringify(intent);
      },
    };
  }
}

test("T-SERP-07 getCharge sem balance_transaction não devolve providerFeeCents", async () => {
  const withoutFee: Record<string, Record<string, unknown>> = {
    "latest_charge ausente": { id: "pi_t07", status: "succeeded", amount_received: 10_350 },
    "latest_charge sem balance_transaction": { id: "pi_t07", status: "succeeded", amount_received: 10_350, latest_charge: {} },
    "balance_transaction sem fee": { id: "pi_t07", status: "succeeded", amount_received: 10_350, latest_charge: { balance_transaction: {} } },
  };
  for (const [label, intent] of Object.entries(withoutFee)) {
    const http = new FakeHttpClient(intent);
    const adapter = new StripePaymentAdapter(http as never, async () => "test-secret");
    const lookup = await adapter.getCharge("pi_t07");
    assert.equal(lookup.paidCents, 10_350, label);
    assert.equal("providerFeeCents" in lookup, false, `${label}: tarifa ausente virou ${JSON.stringify(lookup)}`);
    assert.equal(http.requests.length, 1, `${label}: sem balance_transaction não há segunda chamada`);
  }

  // Controle positivo: com a tarifa no balance_transaction expandido, ela vem como está.
  const http = new FakeHttpClient({ id: "pi_t07", status: "succeeded", amount_received: 10_350, latest_charge: { balance_transaction: { fee: 100 } } });
  const adapter = new StripePaymentAdapter(http as never, async () => "test-secret");
  assert.equal((await adapter.getCharge("pi_t07")).providerFeeCents, 100);
});

test("T-SERP-06M-MEM a porta de entradas do livro só é chamada com UM meio; 2 ou 3 meios levam ledgers [] à fila", async () => {
  const [{ ImpoundPaymentService }, { InMemoryImpoundPaymentRepository }, types] = await Promise.all([
    import("../src/modules/impound-payments/impound-payment.service.js"),
    import("../src/modules/impound-payments/impound-payment.repository.js"),
    import("../src/modules/impound-payments/impound-payment.types.js"),
  ]);
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const repository = new InMemoryImpoundPaymentRepository({
    findYardAccount: async () => ({ status: "active", isActive: true, currency: "BRL" }),
    processState: async () => ({ processStatus: "RELEASE_IN_PROGRESS", activeReleaseKind: "STANDARD", yardId }),
    settleableDue: async () => ({ dueCents: 10_000, overAccruedUnreconciled: false, currency: "BRL" }),
  });
  const reservations: unknown[] = [];
  const processLock = repository.withProcessLock.bind(repository);
  repository.withProcessLock = (tenant, process, work) => processLock(tenant, process, (scope) => work({
    ...scope,
    enqueue: async (line, reservation) => {
      reservations.push(reservation);
      return scope.enqueue(line);
    },
  }));
  const { calculatePayoutPlan } = await import("../src/modules/payouts/payout-allocation.engine.js");
  const plan = calculatePayoutPlan({
    serviceDueCents: 10_000n, gatewayFeeCents: 0n, invoiceRate: "20", municipalRate: "0",
    platformMarginRate: "2.5", yardActive: true, profileShares: [], rule: null,
  });
  const payout = { yardActive: true, rule: null, plan };
  let chosenPayout = payout;
  const calls: string[] = [];
  const tariff = {
    id: randomUUID(),
    provider: "stripe" as const,
    currency: "BRL" as const,
    paymentMethod: "pix" as const,
    cardRegion: "not_applicable" as const,
    installmentCount: 0,
    fixedFeeCents: 100,
    percentageRateMicros: 0,
    calculationRule: "gross_up_minimum_net_v1" as const,
    effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
    createdBy: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
  };
  const ledgerInputs = {
    async resolve(input: { method: string; yardId: string; serviceDueCents: number; at: Date }) {
      calls.push(input.method);
      return {
        ok: true as const,
        payout: chosenPayout,
        value: {
          yardId: input.yardId,
          serviceDueCents: input.serviceDueCents,
          platformMarginPercentage: "2.5",
          yardAmountCents: 8_000,
          managerAmountCents: 2_000,
          yardRecipientRef: "yard:server",
          managerRecipientRef: "manager:server",
          platformRecipientRef: "PLATFORM_MARGIN",
          tariff,
          chargeBusinessAt: input.at,
        },
      };
    },
  };
  const service = new ImpoundPaymentService(
    repository,
    {
      resolve: async (owner: string) => ({
        ok: true as const,
        account: { scope: "organization" as const, connectionId: randomUUID(), ownerTenantId: owner },
        provider: "stripe",
        methods: types.PAYMENT_METHODS,
      }),
    } as never,
    { isEnabled: async () => true },
    () => new Date("2026-12-21T12:00:00.000Z"),
    { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] } as never,
    { get: async () => ({}) },
    ledgerInputs as never,
  );
  const actor = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: [] } as never;
  const payer = { payerName: "Maria da Silva", payerDocument: "529.982.247-25" };

  await service.create(actor, randomUUID(), { ...payer, methods: ["pix"] });
  await service.create(actor, randomUUID(), { ...payer, methods: ["pix", "credit_card"] });
  await service.create(actor, randomUUID(), payer);

  assert.deepEqual(calls, ["pix"], "a porta só é chamada no pedido de um meio");
  const lines = repository.outboxForTests();
  assert.deepEqual(
    lines.map((line) => line.ledgers.map((ledger) => [ledger.operation, ledger.yardId, ledger.serviceDueCents, ledger.platformMarginCents, ledger.providerFeeCents, ledger.amountCents])),
    [[["charge:pix", yardId, 10_000, 0, 100, 10_100]], [], []], // sem divisão no Stripe, a margem não entra na cobrança
  );
  assert.deepEqual(reservations, [payout, undefined, undefined], "T-02B-DOIS-LIVROS: o plano congelado segue na mesma unidade");

  const shift = (kind: string, cents: bigint) => plan.allocations.map((part) => part.kind === kind ? { ...part, amountCents: part.amountCents + cents } : part);
  const divergent: Record<string, typeof plan> = {
    "margem da cabeça": { ...plan, platformMarginCents: 249n },
    "parte da margem": { ...plan, allocations: shift("PLATFORM_MARGIN", 1n) },
    "parte da gestora": { ...plan, allocations: shift("RESIDUAL", -1n) },
    "retido do pátio": { ...plan, holds: plan.holds.map((hold) => ({ ...hold, amountCents: hold.amountCents - 1n })) },
    "valor devido": { ...plan, serviceDueCents: 9_999n },
    "total bruto": { ...plan, grossCents: plan.grossCents + 1n },
    "tarifa descontada das partes": { ...plan, gatewayFeeCents: 100n },
  };
  for (const [label, changed] of Object.entries(divergent)) {
    chosenPayout = { ...payout, plan: changed };
    const mismatchProcess = randomUUID();
    await assert.rejects(service.create(actor, mismatchProcess, { ...payer, methods: ["pix"] }), {
      reason: "ledger_amount_mismatch",
    }, `T-02B-DOIS-LIVROS: ${label} divergente recusa antes da fila`);
    assert.equal(repository.outboxForTests().length, 3, label);
    assert.deepEqual(await repository.listByProcess(tenantId, mismatchProcess), [], label);
  }
});
