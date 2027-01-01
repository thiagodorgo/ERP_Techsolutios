import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { Prisma } from "@prisma/client";
import express from "express";
import { createOwnerPortalRouter } from "../src/modules/owner-portal/owner-portal.routes.js";
import { InMemoryPortalAccessLogRepository, signOwnerSession } from "../src/modules/portal-shared/index.js";
import type { PayoutObligationReceiptDecision } from "../src/modules/payouts/payout-obligation.types.js";
import { settleConfirmedPayoutCredits } from "../src/modules/payouts/payout-settlement.service.js";
import { stripeCapture, withSignedF1Webhook } from "./helpers/m05-03-signed-webhook.js";
import { observeRecordedPayout } from "../src/modules/payouts/payout-reconciliation-prisma.repository.js";
import type { PayoutObligationReceipt } from "../src/modules/payouts/payout-obligation.types.js";

import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";
import { M03_POWER_PERMISSIONS, M03_SCREEN_PERMISSIONS } from "../src/modules/charging/m03-access.contract.js";
import { createMemorySettlementUnitRunner } from "../src/modules/charging/charge.repository.js";
import { getMemoryChargeRepositoryForTests } from "../src/modules/charging/charge.service.js";
import type { SettlementUnitRunner } from "../src/modules/charging/charge.types.js";
import type { Permission } from "../src/modules/core-saas/permissions/catalog.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryFinancialEntryRepositoryForTests } from "../src/modules/financial-entries/financial-entry.service.js";
import { ImpoundService, getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundPaymentLedgerSnapshot } from "../src/modules/impound-payments/impound-payment-ledger.service.js";
import { PrismaOnlinePaymentStore } from "../src/modules/impound-payments/impound-payment.online-store.prisma.js";
import { InMemoryImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment.repository.js";
import { createImpoundPaymentRouter } from "../src/modules/impound-payments/impound-payment.routes.js";
import { ImpoundPaymentService } from "../src/modules/impound-payments/impound-payment.service.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { composePatioRequery, composePatioSettlement } from "../src/modules/subscription-billing/outbox/channel.runtime.js";
import type { PaymentProviderPort, PatioPaymentObservation } from "../src/modules/subscription-billing/providers/payment/payment-provider.port.js";
import { InMemoryProviderReconciliationRepository } from "../src/modules/subscription-billing/providers/provider-reconciliation.repository.js";
import { ProviderReconciliationService } from "../src/modules/subscription-billing/providers/provider-reconciliation.service.js";
import { InMemoryStatementRepository } from "../src/modules/subscription-billing/statements/statement.repository.js";
import { StatementService } from "../src/modules/subscription-billing/statements/statement.service.js";
import { StatementSettlementService } from "../src/modules/subscription-billing/statements/statement-settlement.service.js";
import { reconcileWebhookEvent } from "../src/modules/subscription-billing/webhooks/reconcile.service.js";
import { InMemoryStatementRefRepository } from "../src/modules/subscription-billing/webhooks/statement-refs.repository.js";
import { InMemoryWebhookEventRepository } from "../src/modules/subscription-billing/webhooks/webhook-events.repository.js";

const paidAt = new Date("2027-02-13T15:00:00Z");
const now = new Date("2027-02-14T15:00:00Z");
const permissions = [M03_POWER_PERMISSIONS.requeryPayment, M03_SCREEN_PERMISSIONS.onlinePayment];

async function world(chargeAmount = "10.00", resourceId = "pi_patio", publicPrincipalId?: string) {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const charges = getMemoryChargeRepositoryForTests();
  const yards = getMemoryYardRepositoryForTests();
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId, name: "Conta", kind: "cash", currency: "BRL", openingBalance: 0, status: "active",
  });
  const yard = await yards.createYard({
    tenantId, name: "Pátio", address: "Rua", branchId: randomUUID(), timezone: "America/Sao_Paulo",
  });
  await yards.updateYard({ tenantId, yardId: yard.id, financialAccountId: account.id });
  const open = (yardId: string) => impound.openFromRemovalAtomic({
    tenantId, yardId, serviceOrderId: randomUUID(), profileId: randomUUID(),
    ownerName: "Pessoa proprietaria", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintetico", vehicleColor: "Prata", originAuthority: "Autoridade", unidentifiedReason: "Vistoria pendente", completedAt: paidAt, actorId: userId,
  });
  const process = await open(yard.id);
  const otherYard = await open(randomUUID());
  impound.seedProcessForTests({ ...process, status: "ACTIVE_CUSTODY" });
  await charges.createManualCharge({
    tenantId, actorId: userId, processId: process.id, kind: "ADDITIONAL", quantity: "1.00",
    totalAmount: chargeAmount, unitAmount: chargeAmount, currency: "BRL", occurredAt: paidAt,
  });
  const intents = new InMemoryImpoundPaymentRepository({
    async processState(tenant, processId) {
      const row = await impound.findProcessById(tenant, processId);
      return row && { processStatus: row.status, yardId: row.yardId };
    },
    async settleableDue() { return { dueCents: 1000, overAccruedUnreconciled: false, currency: "BRL" }; },
    async findYardAccount() { return undefined; },
    async findPublicPayer() {
      return publicPrincipalId ? { id: publicPrincipalId, name: "Pagador", document: "11144477735" } : undefined;
    },
  });
  const connection = { scope: "organization", connectionId: randomUUID() } as const;
  const intent = await intents.withProcessLock(tenantId, process.id, async scope => {
    const created = await scope.insertIntent({
      tenantId, processId: process.id, amountCents: 1100, currency: "BRL", methods: ["pix"], payerName: "Pagador",
      payerDocument: "00000000000", provider: "stripe", account: connection,
      ...(publicPrincipalId ? { publicPrincipalId, clientActionId: "pay" } : { actorId: userId }),
      occurredAt: paidAt, expiresAt: now,
    });
    await scope.insertRef({ intentId: created.id, tenantId, provider: "stripe", account: connection, watch: "open", externalChargeId: resourceId });
    const ledger = {
      id: randomUUID(), tenantId, yardId: yard.id, intentId: created.id, operation: "charge:pix", provider: "stripe",
      externalReference: "pcl_" + created.id, currency: "BRL", amountCents: 1100, serviceDueCents: 1000,
      providerFeeCents: 100, platformMarginCents: 0,
    } as ImpoundPaymentLedgerSnapshot;
    await scope.enqueue({ tenantId, intentId: created.id, kind: "patio_charge_create", reference: "patio:" + created.id, ledgers: [ledger] });
    return created;
  });
  assert.ok(intent);
  const runner = createMemorySettlementUnitRunner(charges, impound,
    async () => ({ examined: false, accrued: 0, errors: 0 }), undefined, yards, undefined, undefined, intents);
  return { tenantId, userId, impound, process, otherYard, yard, intents, intent, runner, resourceId };
}

function paidNotice(w: Awaited<ReturnType<typeof world>>) {
  return {
    tenantId: w.tenantId, intentId: w.intent.id, provider: "stripe", externalEventId: "evt_captura",
    externalResourceId: w.resourceId, receivedAt: now, providerPaidAt: paidAt, paidCents: 1100, chargeStatus: "paid",
    stripeCharge: {
      intentId: w.resourceId, chargeId: "ch_" + w.intent.id, method: "pix",
      ledgerReference: "pcl_" + w.intent.id, adjustmentPending: false,
    },
  } as const;
}

test("T-22 · a observação Stripe precisa coincidir com os dois recibos gravados", async () => {
  const capture = {
    reference: "patio:intent", resourceId: "pi_captura", chargeId: "ch_captura",
    ledgerReference: "pcl_captura", paidAt, receivedAt: now,
  };
  const { stripe, eventId } = stripeCapture(capture);
  const target = { provider: "stripe", currency: "BRL", expectedCents: 1100, processId: "processo", yardId: "patio" };
  const payment = {
    provider_payment_intent_id: capture.resourceId, external_charge_id: capture.chargeId,
    gross_cents: 1100n, provider_paid_at: paidAt,
  };
  const receipt = {
    tenantId: "org", yardId: target.yardId, channel: "NEW", kind: "PRIMARY", state: "PAID",
    obligationKey: "org:titulo:1", paymentRef: capture.chargeId, expectedCents: 1100, accumulatedCents: 1100,
    currency: "BRL", confirmedAt: paidAt.toISOString(), evidenceRef: eventId, recipientCredits: [],
  } as const;
  const read = (stored: typeof payment, obligation: PayoutObligationReceipt = receipt) =>
    observeRecordedPayout(stripe, "intent", target, stored, obligation);
  const result = await read(payment);
  assert.equal(result?.evidenceRef, eventId);
  assert.deepEqual(result?.recipientCredits, []);
  assert.equal(await read({ ...payment, gross_cents: 1099n }), null);
  assert.equal(await read({ ...payment, provider_paid_at: new Date(paidAt.getTime() + 1000) }), null);
  assert.equal(await read(payment, { ...receipt, paymentRef: "ch_alheia" }), null);
  assert.equal(await read(payment, { ...receipt, currency: "USD" }), null);
});

test("G1 · fonte ativa sem evidência deixa pendente e F3 desligada preserva applied", async () => {
  const w = await world();
  let sourceReads = 0;
  let unitRuns = 0;
  let applied = 0;
  const deps = {
    runner: {
      run: (tenantId, work, reopenProcessId) => {
        unitRuns++;
        return w.runner.run(tenantId, work, reopenProcessId);
      },
    } satisfies Pick<typeof w.runner, "run">,
    resolveReference: w.intents.resolveImpoundPaymentReference.bind(w.intents),
    findIntent: w.intents.findById.bind(w.intents),
    now: () => now,
    onApplied: () => { applied++; },
  };
  const active = composePatioSettlement({
    ...deps,
    async projectConfirmedStripe05bFee() {},
    payoutAllocation: "provider_split" as const,
    async readPayoutConfirmation() {
      sourceReads++;
      return undefined;
    },
  });
  assert.equal(await active.reconcileTrustedImpoundPayment(paidNotice(w)), "pending_reconciliation");
  assert.deepEqual({ sourceReads, unitRuns, applied }, { sourceReads: 1, unitRuns: 0, applied: 0 });
  assert.deepEqual(await w.intents.findById(w.tenantId, w.intent.id), w.intent);

  const disabled = composePatioSettlement({ ...deps, async projectConfirmedStripe05bFee() {}, payoutAllocation: "outside_provider" });
  assert.equal(await disabled.reconcileTrustedImpoundPayment(paidNotice(w)), "applied");
  assert.equal(applied, 1);
  assert.equal((await w.intents.findById(w.tenantId, w.intent.id))?.appliedCents, 1000);
});

test("CA-07 · sem destino da tarifa, sem forma de repasse ou com cobrança não paga, nada é baixado e o recibo é retomável", async () => {
  const w = await world();
  let unitRuns = 0;
  const deps = {
    runner: { run: (tenantId, work, reopen) => { unitRuns++; return w.runner.run(tenantId, work, reopen); } } satisfies Pick<typeof w.runner, "run">,
    resolveReference: w.intents.resolveImpoundPaymentReference.bind(w.intents),
    findIntent: w.intents.findById.bind(w.intents), now: () => now,
  };
  const fee = { async projectConfirmedStripe05bFee() {} };
  const payout = { payoutAllocation: "outside_provider" as const };
  // O tipo já recusa estas composições; o portão também vale para quem chega sem o tipo.
  const compose = (extra: object) => composePatioSettlement({ ...deps, ...extra } as Parameters<typeof composePatioSettlement>[0]);
  const notice = paidNotice(w);
  // @ts-expect-error O repasse pelo provedor exige o leitor mesmo com a tarifa configurada.
  const incomplete = composePatioSettlement({ ...deps, ...fee, payoutAllocation: "provider_split" });
  // @ts-expect-error A confirmação pelo provedor não se aplica ao repasse por fora.
  const ambiguous = composePatioSettlement({ ...deps, ...fee, ...payout, async readPayoutConfirmation() {} });
  assert.deepEqual({
    semNada: await compose({}).reconcileTrustedImpoundPayment(notice),
    semTarifa: await compose(payout).reconcileTrustedImpoundPayment(notice),
    tarifaDesligada: await compose({ ...payout, persistStripeFee: false }).reconcileTrustedImpoundPayment(notice),
    semRepasse: await compose(fee).reconcileTrustedImpoundPayment(notice),
    semLeitor: await incomplete.reconcileTrustedImpoundPayment(notice),
    repasseDesconhecido: await compose({ ...fee, payoutAllocation: "invalido" }).reconcileTrustedImpoundPayment(notice),
    leitorSemForma: await compose({ ...fee, async readPayoutConfirmation() {} }).reconcileTrustedImpoundPayment(notice),
    formaAmbigua: await ambiguous.reconcileTrustedImpoundPayment(notice),
    semEstado: await compose({
      ...fee, payoutAllocation: "provider_split",
      async readPayoutConfirmation() {
        throw new Error("Consulta indevida sem estado pago");
      },
    }).reconcileTrustedImpoundPayment({ ...notice, chargeStatus: undefined }),
    emAberto: await compose({ ...fee, ...payout }).reconcileTrustedImpoundPayment({ ...notice, chargeStatus: "pending" }),
    estadoDesconhecido: await compose({ ...fee, ...payout }).reconcileTrustedImpoundPayment({ ...notice, chargeStatus: "unknown" }),
  }, {
    semNada: "pending_reconciliation", semTarifa: "pending_reconciliation", tarifaDesligada: "pending_reconciliation",
    semRepasse: "pending_reconciliation", semLeitor: "pending_reconciliation", repasseDesconhecido: "pending_reconciliation",
    leitorSemForma: "pending_reconciliation", formaAmbigua: "pending_reconciliation", semEstado: "pending_reconciliation",
    emAberto: "pending_reconciliation", estadoDesconhecido: "pending_reconciliation",
  });
  assert.equal(unitRuns, 0, "nenhuma unidade de baixa foi aberta");
  assert.deepEqual(await w.intents.findById(w.tenantId, w.intent.id), w.intent);
  assert.equal((await w.runner.listSettlementsByProcess(w.tenantId, w.process.id)).length, 0);

  // O mesmo aviso baixa uma vez quando a composição está completa.
  assert.equal(await compose({ ...fee, ...payout }).reconcileTrustedImpoundPayment(notice), "applied");
  assert.equal((await w.runner.listSettlementsByProcess(w.tenantId, w.process.id)).length, 1);
});

for (const [label, paidCents, outcome, applied, held, settlements] of [
  ["menor que o cobrado retém tudo e segue pendente", 1099, "pending_reconciliation", 0, 1099, 0],
  ["maior que o cobrado quita só o devido e retém a sobra", 1101, "applied", 1000, 1, 1],
] as const) {
  test("CA-07 · bruto " + label, async () => {
    const w = await world();
    const port = composePatioSettlement({
      runner: w.runner, resolveReference: w.intents.resolveImpoundPaymentReference.bind(w.intents),
      findIntent: w.intents.findById.bind(w.intents), now: () => now,
      async projectConfirmedStripe05bFee() {}, payoutAllocation: "outside_provider",
    });
    assert.equal(await port.reconcileTrustedImpoundPayment({ ...paidNotice(w), paidCents }), outcome);
    const intent = await w.intents.findById(w.tenantId, w.intent.id);
    const receipts = await w.runner.run(w.tenantId, async unit => (await unit.onlinePayments.read({
      intentId: w.intent.id, provider: "stripe", chargeId: "ch_" + w.intent.id, providerIntentId: w.resourceId,
      reference: "patio:" + w.intent.id, account: w.intent.account, method: "pix", ledgerReference: "pcl_" + w.intent.id,
    }, false))?.receipts ?? []);
    assert.deepEqual({
      applied: intent?.appliedCents, held: receipts.reduce((sum, row) => sum + (row.heldCents ?? 0), 0),
      settlements: (await w.runner.listSettlementsByProcess(w.tenantId, w.process.id)).length,
    }, { applied, held, settlements });
  });
}

async function exerciseRequery(withWebhook: boolean, unrelated = false) {
  const providerIntentId = "pi_patio";
  const providerSessionId = withWebhook ? "cs_patio" : undefined;
  const w = await world("10.00", providerSessionId ?? providerIntentId);
  const event = {
    eventId: "evt_captura", kind: "payment_intent.succeeded", occurredAt: paidAt.toISOString(),
    externalReference: "patio:" + w.intent.id, chargeId: w.resourceId,
    providerIntentId, providerChargeId: "ch_" + randomUUID().replaceAll("-", ""),
  };
  const charge = {
    status: "paid" as const, paidCents: 1100, paidAt: event.occurredAt, raw: {
      id: event.chargeId, externalReference: event.externalReference, providerIntentId: event.providerIntentId,
      providerChargeId: event.providerChargeId, providerSessionId, method: "pix", ledgerReference: "pcl_" + w.intent.id, adjustmentPending: false,
    },
  };
  let lookups = 0;
  let proved = true;
  const port = {
    async listPatioEvents() { lookups++; return { events: [event] }; },
    async observePatioPayment(target, id): Promise<PatioPaymentObservation> {
      assert.deepEqual(target, { resourceId: w.resourceId, externalReference: event.externalReference });
      assert.equal(id, event.eventId);
      return proved ? { status: "confirmed", event, charge } : { status: "pending" };
    },
    async getCharge(resource) { return { ...charge, raw: { ...charge.raw, id: resource } }; },
  } satisfies Pick<PaymentProviderPort, "listPatioEvents" | "observePatioPayment" | "getCharge">;
  const events = new InMemoryWebhookEventRepository();
  const statements = new InMemoryStatementRepository(() => now);
  const statementService = new StatementService(statements, { resolve: async () => ({ kind: "skip", reason: "no_subscription" }) },
    { record: async () => {} });
  const resolveReference = w.intents.resolveImpoundPaymentReference.bind(w.intents);
  let confirmation: "off" | "divergent" | "confirmed" = "off";
  let payoutCalls = 0;
  const obligationKey = `${w.tenantId}:origem:fixture`;
  const settlementRunner: Pick<import("../src/modules/charging/charge.types.js").SettlementUnitRunner, "run"> = {
    run: (tenantId, work, reopenProcessId) => w.runner.run(tenantId, unit => {
      // A trava fica no protótipo, como no repositório Prisma: a reconsulta tem de levá-la junto.
      const store: typeof unit.onlinePayments = Object.create(unit.onlinePayments);
      store.lockPayoutObligation = async (key) => { assert.equal(key, obligationKey); };
      const onlinePayments: typeof unit.onlinePayments = Object.create(store);
      onlinePayments.recordPayoutCredits = async (notice, binding, facts, mode) => {
        assert.equal(binding.tenantId, w.tenantId);
        assert.equal(binding.yardId, w.yard.id);
        assert.equal(binding.processId, w.process.id);
        assert.equal(binding.intentId, w.intent.id);
        assert.deepEqual(binding.account, w.intent.account);
        assert.equal(binding.paymentRef, event.providerChargeId);
        assert.equal(notice.externalEventId, event.eventId);
        const replay = { status: "REPLAY", receipt: { ...facts.payment, obligationKey, kind: "PRIMARY", state: "PAID" } } as const;
        if (mode === "validate") return replay;
        payoutCalls++;
        const saved = await unit.onlinePayments.read({
          intentId: binding.intentId, provider: "stripe",
          chargeId: binding.paymentRef, providerIntentId: w.resourceId, reference: event.externalReference,
          account: binding.account, method: "pix", ledgerReference: "pcl_" + w.intent.id,
        }, false);
        assert.equal(saved?.intent.appliedCents, 1000);
        if (confirmation === "divergent") return { status: "REVIEW", reason: "CONFLICTING_EVIDENCE" };
        return replay;
      };
      return work({ ...unit, onlinePayments });
    }, reopenProcessId),
  };
  const settlementDeps = {
    runner: settlementRunner, resolveReference, findIntent: w.intents.findById.bind(w.intents), now: () => now,
    async projectConfirmedStripe05bFee() {},
    payoutAllocation: "provider_split" as const,
    async readPayoutConfirmation() {
      if (confirmation === "off") return undefined;
      return {
        payment: {
          tenantId: w.tenantId, yardId: w.yard.id, obligationKey, channel: "NEW" as const,
          paymentRef: event.providerChargeId, expectedCents: 1100, accumulatedCents: 1100, state: "PAID" as const,
          confirmedAt: event.occurredAt, evidenceRef: "fixture", currency: "BRL",
          recipientCredits: [{
            recipientRef: "recipient", accountRef: "account", creditRef: "individual-credit",
            creditedCents: 1000, creditedAt: event.occurredAt,
          }],
        },
        legacyChargePosition: { state: "NO_LEGACY_CHARGE" as const, obligationKey, evidenceRef: "fixture" },
        legacyConfirmation: { async findBySource() { return undefined; } },
      };
    },
  };
  const deps = {
    events, refs: new InMemoryStatementRefRepository(), ports: {}, patioPorts: { stripe: port },
    settlement: new StatementSettlementService(statements, statementService), resolveImpoundPaymentReference: resolveReference,
  };
  const scopeReader = { listByUserForTenant: async () => [{ scope_type: "YARD" as const, yard_id: w.yard.id }] };
  const processes = new ImpoundService(w.impound, undefined, scopeReader);
  let portEnabled = false;
  const requery = composePatioRequery({
    ...deps, ...settlementDeps, resolvePort: async () => portEnabled ? port : undefined,
  });
  const service = new ImpoundPaymentService(
    w.intents, undefined, undefined, () => now, scopeReader, processes, undefined, w.runner, requery,
  );
  let granted: readonly Permission[] = permissions;
  const app = express();
  app.use(express.json());
  app.use("/api/v1", attachAuthenticatedActor(), createImpoundPaymentRouter(async () => service,
    async () => ({ source: "persistent_rbac", roles: ["manager"], permissions: granted })));
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const call = async (processId = w.process.id, tenantId = w.tenantId, body?: object) => {
      const token = await signAccessToken({ tenant_id: tenantId, user_id: w.userId, email: "user@example.invalid", roles: ["manager"] });
      const response = await fetch(base + "/api/v1/impound-processes/" + processId + "/online-payment/requery", {
        method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: response.headers.get("content-type")?.includes("json") ? await response.json() : await response.text() };
    };
    assert.equal((await call()).status, 503);
    for (const permission of permissions) {
      granted = [permission];
      assert.equal((await call()).status, 403);
    }
    granted = permissions;
    portEnabled = true;
    const missing = await call(randomUUID());
    assert.equal(missing.status, 404);
    assert.deepEqual(await call(w.otherYard.id), missing);
    assert.deepEqual(await call(w.process.id, randomUUID()), missing);
    assert.equal((await call(w.process.id, w.tenantId, { intentId: w.intent.id })).status, 400);
    assert.equal(lookups, 0);

    const acts = () => w.runner.listSettlementsByProcess(w.tenantId, w.process.id);
    const entries = () => getMemoryFinancialEntryRepositoryForTests().findByCompetencia(w.tenantId, "2027-02");
    proved = false;
    assert.deepEqual(await call(), { status: 200, body: { data: { status: "pending_reconciliation" } } });
    assert.equal((await acts()).length, 0);
    assert.equal(await events.find("stripe", event.eventId), undefined);

    if (withWebhook) {
      await events.insertIfAbsent({
        provider: "stripe", externalEventId: event.eventId, externalReference: event.externalReference,
        externalResourceId: unrelated ? "pi_other" : providerIntentId, bodyDigest: "fixture_webhook", signatureOk: true,
      }, now);
    }
    proved = true;
    if (unrelated) {
      assert.deepEqual(await call(), { status: 200, body: { data: { status: "pending_reconciliation" } } });
      assert.equal((await acts()).length, 0);
      assert.equal((await entries()).length, 0);
      return;
    }
    confirmation = "divergent";
    const before = { acts: await acts(), entries: await entries(), intent: await w.intents.findById(w.tenantId, w.intent.id) };
    assert.deepEqual(await call(), { status: 200, body: { data: { status: "pending_reconciliation" } } });
    assert.equal(payoutCalls, 1);
    assert.deepEqual({ acts: await acts(), entries: await entries(), intent: await w.intents.findById(w.tenantId, w.intent.id) }, before);

    confirmation = "confirmed";
    assert.deepEqual(await call(), { status: 200, body: { data: { status: "confirmed" } } });
    assert.equal(payoutCalls, 2);
    const after = { acts: await acts(), entries: await entries(), intent: await w.intents.findById(w.tenantId, w.intent.id) };
    assert.equal(after.acts.length, 1);
    assert.equal(after.entries.length, 1);
    assert.equal(after.intent?.appliedCents, 1000);
    assert.equal((await events.find("stripe", event.eventId))?.provenance, withWebhook ? "webhook" : "stripe_api");
    assert.equal(await reconcileWebhookEvent({ ...deps, impoundPayments: composePatioSettlement(settlementDeps) },
      { provider: "stripe", externalEventId: event.eventId }), "no_op");
    assert.equal(await composePatioSettlement(settlementDeps).reconcileTrustedImpoundPayment({
      tenantId: w.tenantId, intentId: w.intent.id, provider: "stripe", externalEventId: event.eventId,
      externalResourceId: w.resourceId, receivedAt: now, providerPaidAt: paidAt, paidCents: 1100, chargeStatus: "paid",
      stripeCharge: {
        intentId: providerIntentId, sessionId: providerSessionId, chargeId: event.providerChargeId, method: "pix",
        ledgerReference: "pcl_" + w.intent.id, adjustmentPending: false,
      },
    }), "applied");
    assert.equal(payoutCalls, 3);
    assert.deepEqual({ acts: await acts(), entries: await entries(), intent: await w.intents.findById(w.tenantId, w.intent.id) }, after);
    assert.equal((await events.listByProvider("stripe")).length, 1);
  } finally {
    server.close();
    await once(server, "close");
  }
}

test("T-09 / T-2 · POST usa a baixa real e o worker reaplica o mesmo evt_ sem novo efeito",
  () => exerciseRequery(false));
test("T-09 · POST da sessão reaproveita o recibo do webhook já recebido pela intenção Stripe",
  () => exerciseRequery(true));
test("T-09 · outra intenção no recibo do mesmo evento impede a baixa",
  () => exerciseRequery(true, true));


for (const path of ["settled", "held"] as const) {
  test(`G2 · moeda divergente é recusada antes da primeira escrita (${path})`, async () => {
    const w = await world(path === "held" ? "11.00" : "10.00");
    const notice = paidNotice(w);
    const obligationKey = w.tenantId + ":origem:fixture";
    const settlement = composePatioSettlement({
      runner: w.runner,
      resolveReference: w.intents.resolveImpoundPaymentReference.bind(w.intents),
      findIntent: w.intents.findById.bind(w.intents),
      now: () => now,
      async projectConfirmedStripe05bFee() {}, payoutAllocation: "outside_provider",
    });
    const receiptWrites: string[] = [];
    const active = composePatioSettlement({
      runner: {
        run: (tenantId, work, reopenProcessId) => w.runner.run(tenantId, unit => {
          const onlinePayments: typeof unit.onlinePayments = Object.create(unit.onlinePayments);
          onlinePayments.saveReceipt = async (receipt, create) => {
            receiptWrites.push(receipt.heldReason ?? "settled");
            await unit.onlinePayments.saveReceipt(receipt, create);
          };
          onlinePayments.recordPayoutCredits = async () => ({ status: "REVIEW", reason: "CONFLICTING_EVIDENCE" });
          return work({ ...unit, onlinePayments });
        }, reopenProcessId),
      },
      resolveReference: w.intents.resolveImpoundPaymentReference.bind(w.intents),
      findIntent: w.intents.findById.bind(w.intents),
      now: () => now,
      async projectConfirmedStripe05bFee() {},
      payoutAllocation: "provider_split" as const,
      async readPayoutConfirmation() {
        return {
          payment: {
            tenantId: w.tenantId, yardId: w.yard.id, obligationKey, channel: "NEW",
            paymentRef: notice.stripeCharge.chargeId, expectedCents: 1100, accumulatedCents: notice.paidCents,
            state: "PAID", confirmedAt: paidAt.toISOString(), evidenceRef: "fixture", currency: "USD",
            recipientCredits: [],
          },
          legacyChargePosition: undefined,
          legacyConfirmation: { async findBySource() { return undefined; } },
        };
      },
    });
    const outcome = await active.reconcileTrustedImpoundPayment(notice);
    assert.deepEqual({ outcome, receiptWrites }, { outcome: "pending_reconciliation", receiptWrites: [] }, path);
    assert.deepEqual(await w.intents.findById(w.tenantId, w.intent.id), w.intent, path);

    assert.equal(await settlement.reconcileTrustedImpoundPayment(notice), "applied", path);
    assert.equal((await w.intents.findById(w.tenantId, w.intent.id))?.status, path === "held" ? "funds_held" : "settled");
  });
}

test("CA-X1 / CA-4: authenticated public process reuses the provider applicator and authors the settlement", async () => {
  const publicPrincipalId = randomUUID();
  const w = await world(undefined, undefined, publicPrincipalId);
  const ref = "patio:" + w.intent.id;
  const event = {
    eventId: "evt_public_capture", kind: "payment_intent.succeeded", occurredAt: paidAt.toISOString(),
    externalReference: ref, chargeId: w.resourceId, providerIntentId: w.resourceId, providerChargeId: "ch_public",
  };
  const charge = {
    status: "paid" as const, paidCents: 1100, paidAt: event.occurredAt,
    raw: { id: event.chargeId, externalReference: ref, providerIntentId: w.resourceId,
      providerChargeId: "ch_public", method: "pix", ledgerReference: "pcl_" + w.intent.id, adjustmentPending: false },
  };
  const port = {
    async listPatioEvents() { return { events: [event] }; },
    async observePatioPayment(): Promise<PatioPaymentObservation> { return { status: "confirmed", event, charge }; },
    async getCharge() { return charge; },
  };
  const statements = new InMemoryStatementRepository(() => now);
  const statementService = new StatementService(statements, { resolve: async () => ({ kind: "skip", reason: "no_subscription" }) },
    { record: async () => {} });
  const events = new InMemoryWebhookEventRepository();
  const projectedPrincipals: Array<string | undefined> = [];
  const auditWrites: Prisma.AuditLogCreateArgs["data"][] = [];
  const auditStore = new PrismaOnlinePaymentStore({
    auditLog: { async create({ data }: Prisma.AuditLogCreateArgs) { auditWrites.push(data); } },
  } as unknown as Prisma.TransactionClient, w.tenantId);
  const runner: Pick<SettlementUnitRunner, "run"> = {
    run: (tenantId, work) => w.runner.run(tenantId, unit => work({
      ...unit,
      onlinePayments: {
        ...unit.onlinePayments,
        async appendTrail(trail) {
          await unit.onlinePayments.appendTrail(trail);
          await auditStore.appendTrail(trail);
        },
      },
    })),
  };
  const reconciliations = new InMemoryProviderReconciliationRepository();
  const feeService = new ProviderReconciliationService(reconciliations, () => now);
  const requery = composePatioRequery({
    events, refs: new InMemoryStatementRefRepository(),
    settlement: new StatementSettlementService(statements, statementService),
    runner, resolveReference: w.intents.resolveImpoundPaymentReference.bind(w.intents),
    findIntent: w.intents.findById.bind(w.intents), now: () => now,
    resolvePort: async () => port,
    payoutAllocation: "outside_provider",
    async projectConfirmedStripe05bFee(confirmed) {
      projectedPrincipals.push(confirmed.publicPrincipalId);
      if (projectedPrincipals.length === 1) throw new Error("Reprojection necessary");
      await feeService.projectFee(confirmed);
    },
  });
  const service = new ImpoundPaymentService(w.intents, undefined, { isEnabled: async () => true },
    () => now, undefined, undefined, undefined, w.runner, requery);
  const session = { tenantId: w.tenantId, processId: w.process.id };
  assert.deepEqual(await service.requeryPublicPayment(session), { status: "confirmed" });
  assert.deepEqual(await service.requeryPublicPayment(session), { status: "confirmed" });
  assert.deepEqual(projectedPrincipals, [publicPrincipalId, publicPrincipalId]);
  const [settlement, ...duplicates] = await w.runner.listSettlementsByProcess(w.tenantId, w.process.id);
  assert.equal(duplicates.length, 0);
  assert.ok(settlement);
  const stored = await w.runner.findSettlementById(w.tenantId, settlement.id);
  assert.equal(stored?.publicPrincipalId, publicPrincipalId);
  assert.equal(stored?.actorUserId, undefined);
  assert.deepEqual(auditWrites, [{
    tenant_id: w.tenantId, actor_user_id: null, action: "impound_payment.applied",
    entity: "impound_payment_intent", entity_id: w.intent.id,
    metadata: {
      origin: "owner_portal", publicPrincipalId, providerChargeId: event.providerChargeId,
      providerPaidAt: event.occurredAt, appliedCents: 1000, heldCents: 0, reason: null,
    },
  }]);
  const [fee, ...extraFees] = await reconciliations.list({ tenantId: w.tenantId });
  assert.equal(extraFees.length, 0);
  assert.ok(fee?.feeBasis);
  assert.equal(fee.feeBasis.settlementId, settlement.id);
  assert.equal(fee.feeBasis.providerChargeId, event.providerChargeId);
  assert.equal(fee.feeBasis.publicPrincipalId, publicPrincipalId);
  assert.equal((await w.intents.findById(w.tenantId, w.intent.id))?.appliedCents, 1000);
  assert.equal((await events.listByProvider("stripe")).length, 1);
});
test("T-R1-REQUERY-E2E: portal confirma pela baixa real e a repetição preserva um único recebimento", async () => {
  const w = await world(undefined, undefined, randomUUID());
  const reference = "patio:" + w.intent.id;
  const event = {
    eventId: "evt_portal_capture", kind: "payment_intent.succeeded", occurredAt: paidAt.toISOString(),
    externalReference: reference, chargeId: w.resourceId, providerIntentId: w.resourceId, providerChargeId: "ch_portal",
  };
  const charge = {
    status: "paid" as const, paidCents: 1100, paidAt: event.occurredAt,
    raw: { id: w.resourceId, externalReference: reference, providerIntentId: w.resourceId,
      providerChargeId: event.providerChargeId, method: "pix", ledgerReference: "pcl_" + w.intent.id, adjustmentPending: false },
  };
  const statements = new InMemoryStatementRepository(() => now);
  const statementService = new StatementService(statements, { resolve: async () => ({ kind: "skip", reason: "no_subscription" }) },
    { record: async () => {} });
  const events = new InMemoryWebhookEventRepository();
  const requery = composePatioRequery({
    events, refs: new InMemoryStatementRefRepository(),
    settlement: new StatementSettlementService(statements, statementService),
    runner: w.runner, resolveReference: w.intents.resolveImpoundPaymentReference.bind(w.intents),
    findIntent: w.intents.findById.bind(w.intents), now: () => now,
    resolvePort: async () => ({
      async listPatioEvents() { return { events: [event] }; },
      async observePatioPayment(): Promise<PatioPaymentObservation> { return { status: "confirmed", event, charge }; },
      async getCharge() { return charge; },
    }),
    async projectConfirmedStripe05bFee() {}, payoutAllocation: "outside_provider",
  });
  const payments = new ImpoundPaymentService(w.intents, undefined, { isEnabled: async () => true },
    () => now, undefined, undefined, undefined, w.runner, requery);
  const audit = new InMemoryPortalAccessLogRepository();
  const secret = "segredo-sintetico-do-portal";
  const app = express();
  app.use(express.json());
  app.use(createOwnerPortalRouter(async () => { throw new Error("Porta inesperada"); }, {
    tenantId: w.tenantId, sessionSecret: secret, logSecret: "log-sintetico-do-portal",
    resolvePayments: async () => payments, resolveAudit: async () => audit,
  }));
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const token = await signOwnerSession({ processId: w.process.id }, { secret });
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/payment-intent/requery`;
    for (const attempt of [1, 2]) {
      const response = await fetch(url, { method: "POST", body: "{}",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } });
      assert.equal(response.status, 200, `consulta ${attempt}`);
      const { data } = await response.json();
      assert.equal(data.status, "settled");
      assert.equal(data.paidAmountLabel.replace(/\s/g, " "), "R$ 11,00");
      assert.deepEqual(Object.keys(data).sort(), [
        "checkoutAvailable", "expiresAt", "method", "paidAmountLabel", "paidAt", "platformFeeLabel",
        "providerFeeLabel", "status", "totalPayableLabel", "yardAmountLabel",
      ]);
      assert.equal((await w.runner.listSettlementsByProcess(w.tenantId, w.process.id)).length, 1);
      assert.equal((await events.listByProvider("stripe")).length, 1);
    }
    assert.equal(audit.readForTests().filter(row => row.action === "PAYMENT_REQUERY_REQUESTED").length, 2);
    assert.equal((await w.intents.findById(w.tenantId, w.intent.id))?.appliedCents, 1000);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test("CA-4: a processed capture held after cancellation is not a confirmed public payment", async () => {
  const w = await world(undefined, undefined, randomUUID());
  w.intents.seedIntentForTests({ ...w.intent, status: "cancelled", cancelReason: "cancel" });
  const reference = "patio:" + w.intent.id;
  const event = {
    eventId: "evt_public_late", kind: "payment_intent.succeeded", occurredAt: paidAt.toISOString(),
    externalReference: reference, chargeId: w.resourceId, providerIntentId: w.resourceId, providerChargeId: "ch_public_late",
  };
  const charge = {
    status: "paid" as const, paidCents: 1100, paidAt: event.occurredAt,
    raw: {
      id: w.resourceId, externalReference: reference, providerIntentId: w.resourceId,
      providerChargeId: event.providerChargeId, method: "pix", ledgerReference: "pcl_" + w.intent.id,
      adjustmentPending: false,
    },
  };
  const port = {
    async listPatioEvents() { return { events: [event] }; },
    async observePatioPayment(): Promise<PatioPaymentObservation> { return { status: "confirmed", event, charge }; },
  };
  const statements = new InMemoryStatementRepository(() => now);
  const statementService = new StatementService(statements, { resolve: async () => ({ kind: "skip", reason: "no_subscription" }) },
    { record: async () => {} });
  const events = new InMemoryWebhookEventRepository();
  const requery = composePatioRequery({
    events, refs: new InMemoryStatementRefRepository(),
    settlement: new StatementSettlementService(statements, statementService),
    runner: w.runner, resolveReference: w.intents.resolveImpoundPaymentReference.bind(w.intents),
    findIntent: w.intents.findById.bind(w.intents), now: () => now,
    resolvePort: async () => port,
    async projectConfirmedStripe05bFee() {}, payoutAllocation: "outside_provider",
  });
  const service = new ImpoundPaymentService(w.intents, undefined, { isEnabled: async () => true },
    () => now, undefined, undefined, undefined, w.runner, requery);
  const session = { tenantId: w.tenantId, processId: w.process.id };
  const first = await service.requeryPublicPayment(session);
  const replay = await service.requeryPublicPayment(session);
  const actual = await w.intents.findById(w.tenantId, w.intent.id);
  assert.ok(actual);
  assert.equal(actual.status, "funds_held");
  assert.equal(actual.heldReason, "paid_after_cancel");
  assert.equal(actual.paidCents, 1000);
  assert.equal(actual.appliedCents, 0);
  assert.equal((await w.runner.listSettlementsByProcess(w.tenantId, w.process.id)).length, 0);
  assert.equal((await events.find("stripe", event.eventId))?.status, "processed");
  assert.deepEqual([first.status, replay.status], ["pending_reconciliation", "pending_reconciliation"]);
});


for (const alreadyPaidOnLegacy of [false, true]) test("T-06 F1 · webhook assinado e reconsultado confirma uma única baixa e conserva o repasse retido" + (alreadyPaidOnLegacy ? " · antiga PRIMARY" : ""), async () => {
  const w = await world();
  const notice = paidNotice(w);
  const events = new InMemoryWebhookEventRepository();
  const resolveReference = w.intents.resolveImpoundPaymentReference.bind(w.intents);
  const obligationKey = w.tenantId + ":origem:fixture";
  const receipts: Array<Extract<PayoutObligationReceiptDecision, { status: "NEW_RECEIPT" }>> = [];
  if (alreadyPaidOnLegacy) {
    receipts.push({
      status: "NEW_RECEIPT", payout: "LEGACY_RECONCILIATION",
      receipt: {
        tenantId: w.tenantId, yardId: w.yard.id, obligationKey, channel: "LEGACY", paymentRef: "legacy-fixture",
        kind: "PRIMARY", expectedCents: 1000, accumulatedCents: 1000, state: "PAID", currency: "BRL",
        confirmedAt: paidAt.toISOString(), evidenceRef: "legacy-statement-fixture", recipientCredits: [],
      },
    });
  }
  const before = [...receipts];
  const impoundPayments = composePatioSettlement({
    resolveReference, findIntent: w.intents.findById.bind(w.intents), now: () => now,
    async projectConfirmedStripe05bFee() {},
    runner: {
      run: (tenantId, work, reopenProcessId) => w.runner.run(tenantId, unit => {
        const onlinePayments: typeof unit.onlinePayments = Object.create(unit.onlinePayments);
        onlinePayments.lockPayoutObligation = async (key) => { assert.equal(key, obligationKey); };
        onlinePayments.recordPayoutCredits = (_notice, binding, facts, mode) =>
          settleConfirmedPayoutCredits(binding, facts.payment, facts.legacyChargePosition, {
            legacyConfirmation: facts.legacyConfirmation,
            receipts: {
              async lockObligation() { return true; },
              async findPrimary() { return receipts.find(({ receipt }) => receipt.kind === "PRIMARY")?.receipt; },
              async findBySource(source) { return receipts.find(({ receipt }) => receipt.paymentRef === source.paymentRef)?.receipt; },
              async save(decision) { receipts.push(decision); },
            },
            credits: {
              async readCharge() {
                return { grossCents: 1100, currency: "BRL", provider: "stripe", account: w.intent.account, allocations: [] };
              },
              async hasRecordedCredit() { return false; },
              async insertCredit() { throw new Error("Inesperado: crédito enviado sem comprovante"); },
            },
          }, mode);
        return work({ ...unit, onlinePayments });
      }, reopenProcessId),
    },
    payoutAllocation: "provider_split" as const,
    async readPayoutConfirmation(confirmed) {
      assert.equal(confirmed.paidCents, 1100);
      return {
        payment: {
          tenantId: w.tenantId, yardId: w.yard.id, obligationKey, channel: "NEW", paymentRef: notice.stripeCharge.chargeId,
          expectedCents: 1100, accumulatedCents: 1100, state: "PAID", confirmedAt: paidAt.toISOString(),
          evidenceRef: confirmed.externalEventId, currency: "BRL", recipientCredits: [],
        },
        legacyChargePosition: undefined,
        legacyConfirmation: { async findBySource() { return undefined; } },
      };
    },
  });
  const acts = () => w.runner.listSettlementsByProcess(w.tenantId, w.process.id);
  await withSignedF1Webhook({ events, resolveImpoundPaymentReference: resolveReference, impoundPayments }, {
    reference: "patio:" + w.intent.id, resourceId: w.resourceId, chargeId: notice.stripeCharge.chargeId,
    ledgerReference: notice.stripeCharge.ledgerReference, paidAt, receivedAt: now,
  }, async ({ eventId, post, drain }) => {
    assert.equal(await post(false), 401);
    assert.equal(await events.find("stripe", eventId), undefined);
    assert.deepEqual(await acts(), []);
    assert.deepEqual(receipts, before);

    assert.equal(await post(true), 200);
    assert.equal((await events.find("stripe", eventId))?.signatureOk, true);
    assert.equal(await drain(), "settled");
    assert.equal(receipts.length, before.length + 1);
    const receipt = receipts.at(-1)?.receipt;
    assert.equal(receipt?.kind, alreadyPaidOnLegacy ? "DUPLICATE_HELD" : "PRIMARY");
    if (alreadyPaidOnLegacy) {
      assert.deepEqual(receipt?.kind === "DUPLICATE_HELD" && receipt.refundCase, { status: "OPEN" });
    }
    assert.equal(receipts.at(-1)?.payout, alreadyPaidOnLegacy ? "NO_NEW_PAYOUT" : "HELD");
    assert.equal(receipt?.accumulatedCents, 1100);
    const settled = await acts();
    assert.equal(settled.length, alreadyPaidOnLegacy ? 0 : 1);
    const intent = await w.intents.findById(w.tenantId, w.intent.id);
    assert.equal(intent?.appliedCents, alreadyPaidOnLegacy ? 0 : 1000);
    assert.equal(intent?.heldCents, alreadyPaidOnLegacy ? 1000 : 0);
    if (alreadyPaidOnLegacy) assert.equal(intent?.heldReason, "duplicate_payment");

    assert.equal(await post(true), 200);
    assert.deepEqual(await acts(), settled);
    assert.equal(receipts.length, before.length + 1);
  });
});
