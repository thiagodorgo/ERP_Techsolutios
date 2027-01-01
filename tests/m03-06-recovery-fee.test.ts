import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createMemorySettlementUnitRunner } from "../src/modules/charging/charge.repository.js";
import { getMemoryChargeRepositoryForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { createPatioFeeRecovery, type PatioFeeClaim } from "../src/modules/impound-payments/impound-payment.recovery-fee.js";
import { runPatioRecoveryTick, type PatioRecoveryTickDeps } from "../src/modules/impound-payments/impound-payment.recovery-tick.js";
import { RECOVERY_SCAN_COMPLETE, type RecoveryOutcome, type RecoveryRepository, type RecoveryScan } from "../src/modules/impound-payments/impound-payment.recovery.js";
import type { ImpoundPaymentLedgerSnapshot } from "../src/modules/impound-payments/impound-payment-ledger.service.js";
import { applyOnlinePayment, type OnlinePaymentInput } from "../src/modules/impound-payments/impound-payment.online-apply.js";
import { InMemoryImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment.repository.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import { BillingHttpClient, type BillingHttpRequest } from "../src/modules/subscription-billing/providers/http/billing-http.client.js";
import { StripePaymentAdapter } from "../src/modules/subscription-billing/providers/payment/stripe/stripe.adapter.js";
import { InMemoryProviderReconciliationRepository } from "../src/modules/subscription-billing/providers/provider-reconciliation.repository.js";
import { ProviderReconciliationService } from "../src/modules/subscription-billing/providers/provider-reconciliation.service.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";

const created = new Date("2027-01-12T15:00:00Z");
const queued = new Date("2027-01-13T15:00:00Z");
async function world(paidAt = created, dueCents = 10000, tenantId = randomUUID()) {
  const impound = getMemoryImpoundRepositoryForTests();
  const actor = { userId: randomUUID(), tenantId, roles: ["tenant_admin" as const], permissions: [] };
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietaria", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintetico", vehicleColor: "Prata",
    tenantId, actorId: actor.userId, serviceOrderId: randomUUID(), profileId: randomUUID(), completedAt: paidAt,
    originAuthority: "Autoridade", unidentifiedReason: "Aguardando vistoria",
  });
  impound.seedProcessForTests({ ...process, status: "ACTIVE_CUSTODY" });
  const accounts = getMemoryFinancialAccountRepositoryForTests();
  for (const label of ["Conta A", "Conta B"]) {
    await accounts.create({ tenantId, name: label + " " + process.id, kind: "bank", currency: "BRL", openingBalance: 0, status: "active" });
  }
  const { items: [other, account] } = await accounts.list({ tenantId, search: process.id, limit: 2, offset: 0, includeInactive: false });
  assert.ok(other && account);
  const yards = getMemoryYardRepositoryForTests();
  const yard = await yards.createYard({
    tenantId, name: "Pátio " + process.id, address: "Rua", branchId: randomUUID(), timezone: "America/Sao_Paulo",
  });
  await yards.updateYard({ tenantId, yardId: yard.id, financialAccountId: account.id });
  const area = await yards.createArea({ tenantId, yardId: yard.id, kind: "BLOCK", name: "Quadra" });
  const spot = await yards.createSpot({ tenantId, areaId: area.id, code: "V1" });
  await impound.assignSpotAtomic({ tenantId, processId: process.id, spotId: spot.id, occurredAt: paidAt });
  const yardId = yard.id;
  const charges = getMemoryChargeRepositoryForTests();
  const addCharge = (cents: number) => charges.createManualCharge({
    tenantId, actorId: actor.userId, processId: process.id, kind: "ADDITIONAL", quantity: "1.00",
    totalAmount: (cents / 100).toFixed(2), unitAmount: (cents / 100).toFixed(2), currency: "BRL", occurredAt: paidAt,
  });
  await addCharge(dueCents);
  const intents = new InMemoryImpoundPaymentRepository({
    async processState() { return { processStatus: "ACTIVE_CUSTODY" }; },
    async settleableDue() { return { dueCents, overAccruedUnreconciled: false, currency: "BRL" }; },
  });
  const connection = { scope: "organization", connectionId: randomUUID() } as const;
  const intent = await intents.withProcessLock(tenantId, process.id, async scope => {
    const created = await scope.insertIntent({
      tenantId, processId: process.id, amountCents: 10350, currency: "BRL", methods: ["pix"], payerName: "Pagador",
      payerDocument: "00000000000", provider: "stripe", account: connection, actorId: actor.userId, occurredAt: paidAt,
      expiresAt: queued,
    });
    await scope.insertRef({ intentId: created.id, tenantId, provider: "stripe", account: connection, watch: "open" });
    const ledger = {
      id: randomUUID(), tenantId, yardId, intentId: created.id, operation: "charge:pix", provider: "stripe",
      externalReference: "pcl_" + created.id, currency: "BRL", amountCents: 10350, serviceDueCents: 10000,
        providerFeeCents: 100, platformMarginCents: 250,
      parts: [
        { kind: "YARD", amountCents: 8000, recipientRef: "yard-1" },
        { kind: "MANAGER", amountCents: 2000, recipientRef: "manager-1" },
        { kind: "PLATFORM_MARGIN", amountCents: 250, recipientRef: "platform" },
      ],
    } as ImpoundPaymentLedgerSnapshot;
    await scope.enqueue({ tenantId, intentId: created.id, kind: "patio_charge_create", reference: "patio:" + created.id, ledgers: [ledger] });
    return created;
  });
  assert.ok(intent);
  const runner = createMemorySettlementUnitRunner(charges, impound,
    async () => ({ examined: false, accrued: 0, errors: 0 }), undefined, getMemoryYardRepositoryForTests(),
    undefined, undefined, intents);
  const chargeId = "ch_" + randomUUID();
  const input: OnlinePaymentInput = {
    intentId: intent.id, tenantId, provider: "stripe", chargeId, reference: "patio:" + intent.id,
    providerIntentId: "pi_" + randomUUID(), account: connection, grossCents: 10350,
    method: "pix", ledgerReference: "pcl_" + intent.id, registeredAt: queued, captures: [{ providerFactKey: chargeId, grossCents: 10350, occurredAt: paidAt }],
  };

  const read = () => runner.run(tenantId, unit => unit.onlinePayments.read(input, false));
  const acts = () => runner.listSettlementsByProcess(tenantId, process.id);
  return { tenantId, yardId, intent, runner, input, read, acts };
}

test("T-REC-FEE-MEM · ch_ persistido, ausência pendente e zero confirmado", async t => {
  const w = await world();
  const settled = await applyOnlinePayment(w.runner, w.input);
  assert.equal(settled.kind, "settled");
  assert.ok(settled.kind === "settled");
  const { chargeId, providerIntentId, reference, grossCents, ledgerReference } = w.input;
  let now = queued;
  let knownFee: number | undefined;
  const stripeMetadata = { external_reference: reference, ledger_reference: ledgerReference };
  const baseCharge = {
    id: chargeId, payment_intent: providerIntentId, currency: "brl", amount_captured: grossCents,
    amount_refunded: 0, disputed: false, captured: true, paid: true, payment_method_details: { type: "pix" },
  };
  const newest = {
    ...baseCharge, id: "ch_new",
    balance_transaction: { id: "txn_new", source: "ch_new", currency: "brl", amount: grossCents, fee: 70 },
  };
  const paid = {
    id: "evt_original", type: "charge.captured", livemode: false, created: +created / 1000,
    data: { object: baseCharge },
  };
  const newEvent = { ...paid, id: "evt_new", data: { object: newest } };
  const requests: string[] = [];
  const http = new BillingHttpClient({
    provider: "stripe", environment: "sandbox", channelEnabled: false, allowLocalHosts: false, nodeEnv: "test",
  });
  t.mock.method(http, "request", async ({ path }: BillingHttpRequest) => {
    const url = new URL(path, "https://stripe.example.invalid");
    requests.push(url.pathname);
    let value: unknown;
    if (url.pathname === "/events") value = { has_more: false, data: [newEvent, paid] };
    else if (url.pathname === "/events/" + paid.id) value = paid;
    else if (url.pathname === "/events/" + newEvent.id) value = newEvent;
    else if (url.pathname === "/payment_intents/" + providerIntentId) value = {
      id: providerIntentId, status: "succeeded", currency: "brl", amount: grossCents,
      amount_received: grossCents, metadata: stripeMetadata, latest_charge: newest,
    };
    else if (url.pathname === "/charges/" + chargeId) value = {
      ...baseCharge, balance_transaction: knownFee === undefined ? null :
        { id: "txn_original", source: chargeId, currency: "brl", amount: grossCents, fee: knownFee },
    };
    else if (url.pathname === "/charges/" + newest.id) value = newest;
    else throw new Error("Consulta inesperada: " + path);
    return { status: 200, headers: {}, json: async <T>() => value as T, text: async () => JSON.stringify(value) };
  });
  const stripe = new StripePaymentAdapter(http, async () => "test-key", () => now, undefined, false);
  const feeRepo = new InMemoryProviderReconciliationRepository();
  const fees = new ProviderReconciliationService(feeRepo);
  const read = async () => (await feeRepo.list({ tenantId: w.tenantId }))[0];
  let outcome: RecoveryOutcome | undefined;
  let scan: RecoveryScan | null = null;
  let claimed = false;
  const claim: PatioFeeClaim = {
    kind: "B", tenantId: w.tenantId, yardId: w.yardId, intentId: w.intent.id, externalReference: reference,
    resourceId: providerIntentId, providerIntentId, providerChargeId: chargeId, settlementId: settled.receipt.settlementId,
    paymentConnectionId: null, paymentGroupId: null, paymentGroupConnectionId: null, token: "test",
    attempts: 0, scan: null, createdAt: created, provedAt: created, expiresAt: queued,
    watchUntil: new Date(+created + 30 * 24 * 60 * 60_000), leaseUntil: new Date(+queued + 120_000),
  };
  const repo: RecoveryRepository = {
    rearm: async () => 0,
    async claimNext() {
      if (claimed) return null;
      claimed = true;
      return { ...claim, leaseUntil: new Date(+now + 120_000), scan };
    },
    async checkpointPage(_claim, next, after) {
      assert.equal(after, scan?.cursor ?? RECOVERY_SCAN_COMPLETE);
      scan = next;
      return true;
    },
    async finish(_claim, next) {
      outcome = next;
      if ("scan" in next && next.scan) scan = next.scan;
      return true;
    },
  };
  const tick = () => {
    claimed = false;
    const deps: PatioRecoveryTickDeps & { repairFee: ReturnType<typeof createPatioFeeRecovery> } = {
      repo, now: () => now, listEvents: input => stripe.listPatioEvents(input),
      readIntent: async () => { throw new Error("B deve reler a projeção da posse"); },
      ingest: async () => { throw new Error("B não gera novo ingresso"); },
      reconcile: async () => { throw new Error("B não reaplica a baixa"); },
      repairFee: createPatioFeeRecovery({
        repo, runner: w.runner, port: stripe, now: () => now,
        readFee: async () => (await read())?.actualProviderFeeCents ?? undefined,
        project: async confirmed => { await fees.projectFee(confirmed); },
      }),
    };
    return runPatioRecoveryTick(deps, [w.tenantId]);
  };

  const before = { money: await w.read(), acts: await w.acts() };
  assert.equal(before.acts.length, 1);
  assert.deepEqual((await tick()).failures, []);
  assert.equal(outcome?.kind, "retry");
  const incomplete = await read();
  assert.equal(incomplete?.actualProviderFeeCents, null, "ausência preserva tarifa desconhecida");
  assert.equal(incomplete?.feeBasis?.settlementId, claim.settlementId);

  now = new Date(+now + 15 * 60_000);
  knownFee = 0;
  assert.deepEqual((await tick()).failures, []);
  const repaired = await read();
  assert.equal(repaired?.id, incomplete?.id);
  assert.equal(repaired?.actualProviderFeeCents, 0);
  assert.equal(repaired?.feeBasis?.providerChargeId, chargeId);
  assert.deepEqual(repaired?.feeBasis?.facts.map(fact => fact.fee), [{ movementId: "txn_original", cents: 0 }]);
  assert.equal(outcome?.kind, "close");
  assert.equal(requests.includes("/events/" + newEvent.id), false);
  assert.equal(requests.includes("/charges/" + newest.id), false);
  assert.deepEqual({ money: await w.read(), acts: await w.acts() }, before);
});