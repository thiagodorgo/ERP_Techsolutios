import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { once } from "node:events";
import { StripePaymentAdapter } from "../src/modules/subscription-billing/providers/payment/stripe/stripe.adapter.js";
import type { BillingHttpClient, BillingHttpRequest } from "../src/modules/subscription-billing/providers/http/billing-http.client.js";
import { createProviderReconciliationPlatformRouter } from "../src/modules/subscription-billing/providers/provider-reconciliation.platform.routes.js";
import { InMemoryProviderReconciliationRepository } from "../src/modules/subscription-billing/providers/provider-reconciliation.repository.js";
import { ProviderReconciliationService, resetProviderReconciliationRuntimeForTests, createDefaultProviderReconciliationService } from "../src/modules/subscription-billing/providers/provider-reconciliation.service.js";
import { randomUUID } from "node:crypto";
import { createMemorySettlementUnitRunner } from "../src/modules/charging/charge.repository.js";
import { getMemoryChargeRepositoryForTests } from "../src/modules/charging/charge.service.js";
import { readStripe05bObligation } from "../src/modules/impound-payments/impound-payment-payout-basis.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundPaymentLedgerSnapshot } from "../src/modules/impound-payments/impound-payment-ledger.service.js";
import type { OnlinePaymentInput } from "../src/modules/impound-payments/impound-payment.online-apply.js";
import { InMemoryImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment.repository.js";
import { composePatioSettlement, type ConfirmedStripePatioSettlement } from "../src/modules/subscription-billing/outbox/channel.runtime.js";
import { StatementService } from "../src/modules/subscription-billing/statements/statement.service.js";
import { StatementSettlementService } from "../src/modules/subscription-billing/statements/statement-settlement.service.js";
import { InMemoryStatementRepository } from "../src/modules/subscription-billing/statements/statement.repository.js";
import { reconcileWebhookEvent } from "../src/modules/subscription-billing/webhooks/reconcile.service.js";
import { InMemoryStatementRefRepository } from "../src/modules/subscription-billing/webhooks/statement-refs.repository.js";
import { InMemoryWebhookEventRepository } from "../src/modules/subscription-billing/webhooks/webhook-events.repository.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";

const created = new Date("2027-01-12T15:00:00Z");
const queued = new Date("2027-04-15T15:00:00Z");
async function world(paidAt = created, dueCents = 10000, tenantId = randomUUID()) {
  const impound = getMemoryImpoundRepositoryForTests();
  const actor = { userId: randomUUID(), tenantId, roles: ["tenant_admin" as const], permissions: [] };
  const process = await impound.openFromRemovalAtomic({
    tenantId, actorId: actor.userId, serviceOrderId: randomUUID(), profileId: randomUUID(), completedAt: paidAt,
    ownerName: "Pessoa proprietaria", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintetico", vehicleColor: "Prata", originAuthority: "Autoridade", unidentifiedReason: "Aguardando vistoria",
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
  const line = await addCharge(dueCents);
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
    method: "pix", registeredAt: queued, captures: [{ providerFactKey: chargeId, grossCents: 10350, occurredAt: paidAt }],
  };

  const read = () => runner.run(tenantId, unit => unit.onlinePayments.read(input, false));
  const acts = () => runner.listSettlementsByProcess(tenantId, process.id);
  return { tenantId, actor, process, impound, yardId, other, account, intent, intents, charges, addCharge, line, runner, input, read, acts };
}

async function scenario(fee?: number) {
  const w = await world();
  const projections: ConfirmedStripePatioSettlement[] = [];
  const service = new ProviderReconciliationService(new InMemoryProviderReconciliationRepository());
  const port = composePatioSettlement({
    runner: w.runner, resolveReference: w.intents.resolveImpoundPaymentReference.bind(w.intents),
    findIntent: w.intents.findById.bind(w.intents), now: () => queued, payoutAllocation: "outside_provider",
    async projectConfirmedStripe05bFee(value) {
      projections.push(value);
      await service.projectFee(value);
    },
  });
  const send = (gross: number, previous?: number, chargeId = w.input.chargeId, movement = "txn_fee") =>
    port.reconcileTrustedImpoundPayment({
      tenantId: w.tenantId, intentId: w.intent.id, provider: "stripe", receivedAt: queued,
      externalEventId: randomUUID(), externalResourceId: w.input.providerIntentId, paidCents: gross,
      providerPaidAt: previous ? queued : created, providerFeeCents: fee,
      stripeCharge: {
        chargeId, intentId: w.input.providerIntentId, method: "pix", ledgerReference: "pcl_" + w.intent.id,
        adjustmentPending: false, previousCapturedCents: previous, feeMovementId: movement,
      },
    });
  const offer = async (id: string, yardIds?: readonly string[]) => {
    return w.runner.run(w.tenantId, unit => readStripe05bObligation({ tenantId: w.tenantId, unit, yardIds }, id));
  };
  return { ...w, projections, send, offer, service, port };
}

for (const fee of [undefined, 130, 70, 100, 0]) {
  test(`T-1 · obrigação integral por ato · tarifa ${fee ?? "ausente"}`, async () => {
    const w = await scenario(fee);
    assert.equal(await w.send(10350), "applied");
    const [act] = await w.acts();
    const obligation = await w.offer(act.id);
    assert.ok(obligation);
    assert.equal(obligation.parts.filter(p => p.kind !== "PLATFORM_MARGIN").reduce((s, p) => s + p.amountCents, 0), 10000);
    assert.deepEqual(obligation.parts.find(p => p.kind === "YARD"), { kind: "YARD", amountCents: 8000, recipientRef: "yard-1" });
    assert.equal(obligation.currency, "BRL");
    assert.equal(obligation.yardId, w.yardId);
    assert.equal(obligation.intentId, w.intent.id);
    assert.equal(obligation.tenantId, w.tenantId);
    assert.equal(obligation.ledgerId, (await w.read())?.ledger?.id);
    assert.equal(obligation.settlementId, act.id);
    assert.equal(await w.offer(act.id, [randomUUID()]), undefined);
    assert.deepEqual(await w.offer(act.id, [w.yardId]), obligation);
    assert.equal(w.projections.length, 1);
    const [line] = await w.service.list();
    assert.equal(line.actualProviderFeeCents, fee ?? null);
    assert.equal(line.differenceCents, fee === undefined ? null : fee - 100);
    assert.equal(line.platformAdjustmentCents, fee === undefined ? null : 100 - fee);
    assert.equal(line.platformPositionCents, fee === undefined ? null : 350 - fee);
    assert.equal(line.ledgerId, obligation.ledgerId);
    assert.equal(line.yardId, obligation.yardId);
    assert.equal(line.tenantId, obligation.tenantId);
    assert.equal(line.intentId, obligation.intentId);
    assert.equal(line.reason, fee === undefined ? "provider_fee_missing" :
      fee === 100 ? "provider_fee_matched" : "provider_fee_mismatch");
  });
}

test("T-1 · retenção, duas capturas, duplicado e replay entregam uma chave por ato", async () => {
  const w = await scenario(130);
  assert.equal(await w.send(5500), "pending_reconciliation");
  assert.equal((await w.read())?.receipts[0].heldCents, 5500);
  assert.equal(w.projections.length, 0);
  assert.deepEqual(await w.acts(), []);
  assert.equal(await w.send(10350, 5500), "applied");
  const [act] = await w.acts();
  const first = await w.offer(act.id);
  assert.ok(first);
  assert.deepEqual(first.allocatedFactKeys, [w.input.chargeId, w.input.chargeId + ":captured:10350"]);
  assert.equal(await w.send(10350, 5500), "applied");
  assert.equal(await w.send(10350, undefined, "ch_duplicate"), "applied");
  assert.equal((await w.read())?.receipts.filter(r => r.isDuplicate).length, 1);
  assert.equal((await w.acts()).length, 1);
  assert.equal(w.projections.length, 2);
  assert.equal((await w.service.list()).length, 1);
  const offers = [first, await w.offer(act.id)];
  const consumed = new Map(offers.flatMap(o => o ? [[o.obligationKey, o.parts] as const] : []));
  assert.equal(consumed.size, 1);
  assert.equal(first.obligationKey, `stripe05b:v1:${w.tenantId}:${first.ledgerId}:${act.id}`);
  assert.deepEqual(offers[0], offers[1]);
});

test("T-1 · recusa bruto e conta inválidos, preserva a quitação com excesso", async () => {
  const w = await scenario(70);
  assert.equal(await w.send(10400), "applied");
  const [act] = await w.acts();
  assert.ok(await w.offer(act.id));
  assert.equal((await w.read())?.receipts[0].heldCents, 50);
  const ledger = w.intents.outboxForTests()[0].ledgers[0];
  const invalid = { ...ledger, amountCents: 10351 };
  const read = w.intents.readOnlineLedger.bind(w.intents);
  w.intents.readOnlineLedger = () => invalid;
  assert.equal(await w.offer(act.id), undefined);
  w.intents.readOnlineLedger = read;
  await w.runner.run(w.tenantId, async unit => {
    const original = unit.settlements.findById.bind(unit.settlements);
    const settlements = { ...unit.settlements, async findById(tenant: string, id: string) {
      const row = await original(tenant, id);
      return row && { ...row, accountId: w.other.id };
    } };
    assert.equal(await readStripe05bObligation({ tenantId: w.tenantId, unit: { ...unit, settlements } }, act.id), undefined);
  });
});

test("T-1 · estorno retira a chave antiga e o novo ato tem identidade própria", async () => {
  const w = await scenario();
  assert.equal(await w.send(10350), "applied");
  const [first] = await w.acts();
  const original = await w.offer(first.id);
  assert.ok(original);
  const nextId = randomUUID();
  await w.runner.run(w.tenantId, async unit => {
    const act = await unit.settlements.findById(w.tenantId, first.id);
    assert.ok(act?.receiptId && act.paymentIntentId && act.postingDate);
    await unit.reversals.insert({
      id: randomUUID(), tenantId: w.tenantId, processId: act.processId, settlementId: act.id,
      titleId: act.titleId, originalEntryId: act.entryId, counterEntryId: randomUUID(),
      actorUserId: act.actorUserId, clientActionId: randomUUID(), requestFingerprint: act.requestFingerprint,
      reason: "Estorno do ato", reopenedChargeCount: 1, occurredAt: queued,
    });
    assert.equal(await readStripe05bObligation({ tenantId: w.tenantId, unit }, first.id), undefined);
    // O depósito simula a nova alocação autorizada pela baixa, com os mesmos ingressos.
    await unit.settlements.insert({
      ...act, id: nextId, origin: "online", paymentIntentId: act.paymentIntentId,
      receiptId: act.receiptId, actNumber: 2, postingDate: act.postingDate,
      clientActionId: `online:${act.receiptId}:2`, receipt: { ...act.receipt, settlementId: nextId },
    });
    await unit.onlinePayments.incrementAct(act.receiptId, 2);
  });
  assert.equal(await w.offer(first.id), undefined);
  const second = await w.offer(nextId);
  assert.ok(second);
  assert.notEqual(second.obligationKey, original.obligationKey);
  assert.deepEqual(second.parts, original.parts);
  assert.deepEqual(second.allocatedFactKeys, original.allocatedFactKeys);
  assert.equal(await w.send(10350, undefined, "ch_second"), "applied");
  assert.equal((await w.read())?.receipts.find(r => r.chargeId === "ch_second")?.isDuplicate, true);
  assert.deepEqual(await w.offer(nextId), second);
});

test("T-2 · leitura e decisão independentes nas três portas da plataforma", async t => {
  resetProviderReconciliationRuntimeForTests();
  t.after(resetProviderReconciliationRuntimeForTests);
  const service = await createDefaultProviderReconciliationService();
  const w = await scenario();
  await w.send(10350);
  const row = await service.projectFee(w.projections[0]);
  const app = express();
  app.use(express.json());
  app.use("/api/v1/platform/billing", createProviderReconciliationPlatformRouter());
  const root = "/api/v1/platform/billing/reconciliations";
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const call = async (path: string, permission: string, status: number, role = "platform_admin", method = "GET") => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method, headers: {
        "x-role": role, "x-user-id": randomUUID(), "x-tenant-id": randomUUID(), "x-permissions": permission,
        "content-type": "application/json",
      }, body: method === "POST" ? JSON.stringify({ note: "Extrato conferido" }) : undefined,
    });
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    return body;
  };
  const read = "platform:billing:read";
  const settle = "platform:billing:settle";
  for (const path of [root, root + "/" + row.id]) {
    await call(path, settle, 403);
    await call(path, "", 403, "tenant_admin");
    const result = await call(path, read, 200);
    const data = Array.isArray(result.data) ? result.data[0] : result.data;
    assert.equal(data.platformAdjustmentCents, null);
    assert.equal(data.actualProviderFeeCents, null);
    assert.equal(data.feeLabel, "Tarifa real pendente");
    assert.equal(data.providerChargeId, w.input.chargeId);
    assert.equal(data.yardId, w.yardId);
  }
  const decision = root + "/" + row.id + "/decision";
  await call(decision, read, 403, "platform_admin", "POST");
  await call(decision, "", 403, "tenant_admin", "POST");
  await call(decision, settle, 200, "platform_admin", "POST");
  assert.equal((await service.get(row.id)).status, "CLOSED");
});

test("T-3 · movimento compartilhado, ausência parcial, igualdade em CLOSED e conflito", async () => {
  const w = await scenario();
  await w.send(5500);
  await w.send(10350, 5500);
  const [projection] = w.projections;
  const [first, second] = projection.facts;
  const fee = { movementId: "txn_same", cents: 100 };
  const partial = await w.service.projectFee({ ...projection, facts: [{ ...first, fee }, second] });
  assert.equal(partial.actualProviderFeeCents, null);
  const closed = await w.service.decide(partial.id, randomUUID(), "Verificado no extrato");
  const complete = await w.service.projectFee({ ...projection, facts: [first, { ...second, fee }] });
  assert.equal(complete.actualProviderFeeCents, 100);
  assert.equal(complete.reason, "provider_fee_matched");
  assert.equal(complete.differenceCents, 0);
  assert.equal(complete.status, "CLOSED");
  assert.equal(complete.decisionNote, closed.decisionNote);
  assert.equal(complete.decidedBy, closed.decidedBy);
  assert.deepEqual(complete.closedAt, closed.closedAt);
  const conflict = await w.service.projectFee({ ...projection, facts: [
    { ...first, fee: { ...fee, cents: 130 } }, second,
  ] });
  assert.equal(conflict.actualProviderFeeCents, 100);
  assert.equal(conflict.feeBasis?.conflicts.length, 1);
  assert.deepEqual(await w.service.projectFee(projection), conflict);
  assert.equal((await w.service.list()).length, 1);
});

test("T-3 · Stripe reconsulta o ch_ original e vincula somente o movimento do incremento", async () => {
  const reference = "patio:" + randomUUID();
  const charge = {
    id: "ch_original", payment_intent: "pi_original", currency: "brl", paid: true, captured: true,
    amount_captured: 10350, amount_refunded: 0, disputed: false, payment_method_details: { type: "pix" },
    balance_transaction: { id: "txn_total", source: "ch_original", amount: 10350, currency: "brl", fee: 100 },
  };
  const movement = { id: "txn_increment", amount: 4850, fee: 70, currency: "brl", source: charge.id };
  const intent = { id: charge.payment_intent, amount_received: 10350, currency: "brl", status: "succeeded",
    metadata: { external_reference: reference }, latest_charge: { ...charge, id: "ch_other" } };
  const event = { id: "evt_capture", type: "charge.updated", created: created.getTime() / 1000,
    data: { object: { ...charge, balance_transaction: movement.id }, previous_attributes: { amount_captured: 5500 } } };
  const paths: string[] = [];
  const client = {
    async request(req: BillingHttpRequest) {
      paths.push(req.path);
      const payload = req.op === "getCaptureEvent" ? event : req.op === "getEventCharge" ? charge :
        req.op === "getBalanceTransaction" ? movement : intent;
      return { status: 200, headers: {}, async json<T>() { return payload as T; }, async text() { return ""; } };
    },
  };
  const adapter = new StripePaymentAdapter(client as BillingHttpClient, async () => "test-secret");
  const lookup = () => adapter.getCharge(intent.id, { externalEventId: event.id, externalReference: reference });
  const result = await lookup();
  assert.ok(paths.some(path => path.startsWith("/charges/ch_original?")));
  assert.equal(result.raw.providerChargeId, charge.id);
  assert.equal(result.raw.feeMovementId, movement.id);
  assert.equal(result.providerFeeCents, 70);
  movement.amount = 10350;
  assert.equal((await lookup()).providerFeeCents, undefined);
  movement.amount = 4850;
  movement.source = "ch_other";
  assert.equal((await lookup()).providerFeeCents, undefined);
});

for (const { label, refundCents, laterCaptureCents, outcomes, unlinked } of [
  { label: "sem devolução", refundCents: 0, laterCaptureCents: 0, outcomes: ["settled", "no_op"], unlinked: false },
  // A devolução comprovada já se aplica: desconstitui o ato, e a tarifa continua no relatório dele.
  { label: "com devolução posterior", refundCents: 350, laterCaptureCents: 0, outcomes: ["settled", "no_op"], unlinked: true },
  // O acumulado maior depende do aviso da segunda captura, então o ajuste segue pendente.
  { label: "com devolução e acumulado posterior maior", refundCents: 350, laterCaptureCents: 500,
    outcomes: ["pending_reconciliation", "pending_reconciliation"], unlinked: false },
]) {
  test(`G-1 · recupera tarifa após falha pós-commit ${label}`, async () => {
    const w = await world();
    const service = new ProviderReconciliationService(new InMemoryProviderReconciliationRepository());
    const resolveReference = w.intents.resolveImpoundPaymentReference.bind(w.intents);
    let failProjection = true;
    const impoundPayments = composePatioSettlement({
      runner: w.runner, resolveReference, findIntent: w.intents.findById.bind(w.intents), now: () => queued, payoutAllocation: "outside_provider",
      async projectConfirmedStripe05bFee(value) {
        if (failProjection) throw new Error("projeção indisponível após commit");
        await service.projectFee(value);
      },
    });
    const externalEventId = "evt_capture";
    const { chargeId, providerIntentId, reference, grossCents } = w.input;
    const createdAt = created.getTime() / 1000;
    const capture = {
      id: chargeId, payment_intent: providerIntentId, currency: "brl", paid: true, captured: true,
      amount_captured: grossCents, amount_refunded: 0, disputed: false, payment_method_details: { type: "pix" },
      balance_transaction: { id: "txn_capture", source: chargeId, currency: "brl", amount: grossCents, fee: 130, created: createdAt },
    };
    let amountRefunded = 0;
    let capturedTotal = grossCents;
    const client = {
      async request(req: BillingHttpRequest) {
        const responses: Record<string, unknown> = {
          getCaptureEvent: { id: externalEventId, type: "charge.succeeded", created: createdAt, data: { object: capture } },
          getCharge: {
            id: providerIntentId, status: "succeeded", amount_received: capturedTotal, currency: "brl",
            latest_charge: { ...capture, amount_captured: capturedTotal, amount_refunded: amountRefunded },
            metadata: { external_reference: reference },
          },
          // O job liga o aviso ao pedido relendo a intenção e a página dela.
          getEventIntent: { id: providerIntentId, currency: "brl", metadata: { external_reference: reference } },
          resolveSession: { has_more: false, data: [] },
          getBalanceTransaction: capture.balance_transaction,
          listChargeRefunds: {
            has_more: false,
            data: [{
              id: "re_later", charge: chargeId, payment_intent: providerIntentId, currency: "brl",
              amount: amountRefunded, status: "succeeded", balance_transaction: {
                id: "txn_refund", currency: "brl", source: "re_later", amount: -amountRefunded, created: createdAt + 86400,
              },
            }],
          },
        };
        const payload = responses[req.op];
        assert.ok(payload, "operação inesperada: " + req.op);
        return { status: 200, headers: {}, async json<T>() { return payload as T; }, async text() { return ""; } };
      },
    };
    const stripe = new StripePaymentAdapter(client as BillingHttpClient, async () => "test-secret");
    const events = new InMemoryWebhookEventRepository();
    const eventKey = { provider: "stripe", externalEventId };
    await events.insertIfAbsent({
      ...eventKey, externalResourceId: providerIntentId, externalReference: reference,
      signatureOk: true, bodyDigest: "capture",
    }, queued);
    const statements = new InMemoryStatementRepository();
    const statementService = new StatementService(
      statements, { resolve: async () => ({ kind: "skip", reason: "no_subscription" }) }, { record: async () => {} },
    );
    const retry = () => reconcileWebhookEvent({
      events, refs: new InMemoryStatementRefRepository(), ports: { stripe }, impoundPayments,
      resolveImpoundPaymentReference: resolveReference, settlement: new StatementSettlementService(statements, statementService),
    }, eventKey);

    await assert.rejects(retry(), /projeção indisponível/);
    const [act] = await w.acts();
    assert.ok(act);
    assert.equal((await events.find("stripe", externalEventId))?.status, "received");
    assert.deepEqual(await service.list(), []);
    amountRefunded = refundCents;
    capturedTotal += laterCaptureCents;
    failProjection = false;
    const lookup = await stripe.getCharge(providerIntentId, { externalEventId, externalReference: reference });
    assert.equal(lookup.providerFeeCents, 130);
    assert.equal(lookup.paidCents, capturedTotal);
    assert.equal(await retry(), outcomes[0]);
    assert.equal(await retry(), outcomes[1]);
    assert.equal((await events.find("stripe", externalEventId))?.status, outcomes[0] === "settled" ? "processed" : "received");
    assert.deepEqual((await w.acts()).map(row => [row.id, !!row.reversedAt]), [[act.id, unlinked]]);
    const rows = await service.list();
    assert.equal(rows.length, 1, "a tarifa confirmada precisa chegar ao relatório do ato existente");
    const [row] = rows;
    assert.equal(row.feeBasis?.settlementId, act.id);
    assert.equal(row.expectedProviderFeeCents, 100);
    assert.equal(row.actualProviderFeeCents, 130);
    assert.equal(row.platformAdjustmentCents, -30);
  });
}

test("T-3 · retenção efetivada com tarifa conhecida deixa o livro sem linha", async () => {
  const w = await scenario(130);
  await w.addCharge(100);
  assert.equal(await w.send(10350), "applied");
  assert.deepEqual(await w.acts(), []);
  assert.equal((await w.read())?.receipts[0].heldCents, 10000);
  assert.deepEqual(w.projections, []);
  assert.deepEqual(await w.service.list(), []);
});

test("T-3 · divergência legada e conjunto incompatível preservam a cifra anterior", async () => {
  const w = await scenario(100);
  await w.send(10350);
  const [projection] = w.projections;
  const legacy = new ProviderReconciliationService(new InMemoryProviderReconciliationRepository());
  const { tenantId, intentId, yardId, ledgerId } = projection;
  const row = await legacy.recordFeeDifference({
    tenantId, intentId, yardId, ledgerId, provider: "stripe", expectedProviderFeeCents: 100, actualProviderFeeCents: 130,
  });
  assert.ok(row);
  const after = await legacy.projectFee(projection);
  assert.equal(after.actualProviderFeeCents, 130);
  assert.equal(after.feeBasis, null);
  assert.equal(after.legacyConflicts?.[0].reason, "legacy_fee_mismatch");
  const [fact] = projection.facts;
  const incompatible = await w.service.projectFee({
    ...projection, settlementId: randomUUID(), facts: [{ ...fact, moneyEventId: randomUUID() }],
  });
  assert.equal(incompatible.actualProviderFeeCents, 100);
  assert.equal(incompatible.feeBasis?.settlementId, projection.settlementId);
  assert.equal(incompatible.feeBasis?.conflicts[0].reason, "incompatible_basis");
});

test("T-3 · fato só de plataforma integra o bruto e excesso posterior fica fora", async () => {
  const w = await scenario(30);
  assert.equal(await w.send(10000), "pending_reconciliation");
  assert.equal(await w.send(10350, 10000, w.input.chargeId, "txn_platform"), "applied");
  const [act] = await w.acts();
  assert.deepEqual((await w.offer(act.id))?.allocatedFactKeys, [w.input.chargeId]);
  const [first] = await w.service.list();
  assert.deepEqual(first.feeBasis?.facts.map(fact => fact.allocatedCents), [10000, 0]);
  assert.equal(first.actualProviderFeeCents, null);
  assert.equal(await w.send(10000), "applied");
  assert.equal(await w.send(10400, 10350, w.input.chargeId, "txn_excess"), "applied");
  const [complete] = await w.service.list();
  assert.equal(complete.actualProviderFeeCents, 60);
  assert.equal(complete.feeBasis?.facts.length, 2);
});
