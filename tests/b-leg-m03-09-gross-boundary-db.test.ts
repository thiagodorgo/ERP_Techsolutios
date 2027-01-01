import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaSettlementUnitRunner } from "../src/modules/charging/charge-prisma.repository.js";
import { writeLedgerInTx } from "../src/modules/impound-payments/impound-payment-ledger.prisma.js";
import { buildLedgerSnapshot } from "../src/modules/impound-payments/impound-payment-ledger.service.js";
import { readStripe05bObligation } from "../src/modules/impound-payments/impound-payment-payout-basis.js";
import { RlsPrismaImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment-prisma.repository.js";
import type { TrustedImpoundPayment } from "../src/modules/impound-payments/impound-payment.types.js";
import { runPatioChargeDispatch } from "../src/modules/impound-payments/patio-charge.dispatch.js";
import { PrismaPatioChargeRepository } from "../src/modules/impound-payments/patio-charge.prisma.js";
import { composePatioSettlement } from "../src/modules/subscription-billing/outbox/channel.runtime.js";
import { BillingHttpClient } from "../src/modules/subscription-billing/providers/http/billing-http.client.js";
import { StripePaymentAdapter } from "../src/modules/subscription-billing/providers/payment/stripe/index.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "DATABASE_URL é obrigatória para a suíte PostgreSQL.");
const db = createPrismaClient(databaseUrl);
const dispatchDb = createPrismaClient(databaseUrl);
test.after(async () => { await Promise.all([db.$disconnect(), dispatchDb.$disconnect()]); });

// Uma janela sintética futura mantém a fila deste teste fora do alcance dos
// consumidores das outras suítes que usam o relógio do runner compartilhado.
const queuedAt = new Date("2099-02-13T12:00:00.000Z");
const paidAt = new Date("2099-02-13T15:00:00.000Z");
const registeredAt = new Date("2099-02-14T15:00:00.000Z");

async function fixture(t: TestContext, options: {
  afterIntentRead?: () => Promise<void>;
  chargeWithMarginAlreadyAccepted?: boolean;
} = {}) {
  const mark = randomUUID();
  const tenant = await db.tenant.create({ data: { name: mark, slug: mark } });
  const tenantId = tenant.id;
  const scope = { tenant_id: tenantId };
  const seededChargeId = options.chargeWithMarginAlreadyAccepted ? "cs_" + mark : null;

  // Arranjo de n9-tarifa-plataforma-db e b-leg-m03-05b-patio-charge-dispatch-db.
  const ledger = await withTenantRls(db, tenantId, async tx => {
    const [actor] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO users (tenant_id, name, email, status)
      VALUES (${tenantId}::uuid, 'Operador', ${mark + "@example.invalid"}, 'active') RETURNING id
    `;
    const [account] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO financial_accounts (tenant_id, name) VALUES (${tenantId}::uuid, 'Pátio') RETURNING id
    `;
    const fixtureBranchId = await insertFilialSql(tx, tenantId);
    const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id, name, address, financial_account_id, branch_id)
      VALUES (${tenantId}::uuid, 'Pátio', 'Rua', ${account.id}::uuid, ${fixtureBranchId}::uuid) RETURNING id
    `;
    const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
      VALUES (${tenantId}::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id
    `;
    const [process] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, yard_id, owner_name, vehicle_plate, vehicle_model, vehicle_color, origin_authority,
        vehicle_unidentified, unidentified_reason, status)
      VALUES (${tenantId}::uuid, ${profile.id}::uuid, ${yard.id}::uuid, 'Pessoa proprietaria', 'ABC1D23', 'Modelo sintetico', 'Prata', 'Autoridade',
        true, 'Aguardando vistoria', 'ACTIVE_CUSTODY') RETURNING id
    `;
    const [connection] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO payment_connections (tenant_id, provider, scope, methods)
      VALUES (${tenantId}::uuid, 'stripe', 'organization', ARRAY['pix']) RETURNING id
    `;
    await tx.$executeRaw`
      INSERT INTO provider_connections (id, tenant_id, kind, provider, environment, label, status, created_by)
      VALUES (${connection.id}::uuid, ${tenantId}::uuid, 'payment', 'stripe', 'sandbox', 'Stripe teste', 'active', gen_random_uuid())
    `;
    await tx.$executeRaw`
      INSERT INTO billing_provider_configs (provider, kind)
      VALUES ('stripe', 'payment') ON CONFLICT (provider) DO NOTHING
    `;
    const [tariff] = await tx.$queryRaw<Array<{ id: string; created_at: Date; effective_from: Date }>>`
      INSERT INTO billing_provider_tariffs (provider, currency, payment_method, card_region, installment_count,
        fixed_fee_cents, percentage_rate_micros, calculation_rule, effective_from)
      VALUES ('stripe', 'BRL', 'pix', 'not_applicable', 0, 100, 0, 'gross_up_minimum_net_v1', clock_timestamp()) RETURNING id, created_at, effective_from
    `;
    const snapshot = buildLedgerSnapshot({
      tenantId, yardId: yard.id, intentId: randomUUID(), operation: "charge:pix",
      serviceDueCents: 10_000, platformMarginPercentage: "2.5",
      yardAmountCents: 8_000, managerAmountCents: 2_000,
      yardRecipientRef: "yard-ref", managerRecipientRef: "manager-ref", platformRecipientRef: "PLATFORM_MARGIN",
      hasPlatformSplit: seededChargeId !== null,
      chargeBusinessAt: queuedAt, createdBy: actor.id,
      tariff: {
        id: tariff.id, provider: "stripe", currency: "BRL", paymentMethod: "pix", cardRegion: "not_applicable",
        installmentCount: 0, fixedFeeCents: 100, percentageRateMicros: 0, calculationRule: "gross_up_minimum_net_v1",
        effectiveFrom: tariff.effective_from, createdBy: null, createdAt: tariff.created_at,
      },
    });
    await tx.$executeRaw`
      INSERT INTO impound_payment_intents (id, tenant_id, process_id, amount, methods, payer_name, payer_document,
        provider, payment_connection_id, expires_at, settled_charge_ids, created_by)
      VALUES (${snapshot.intentId}::uuid, ${tenantId}::uuid, ${process.id}::uuid, ${snapshot.amountCents / 100},
        ARRAY['pix'], 'Pagador', '00000000000', 'stripe', ${connection.id}::uuid,
        ${registeredAt}, ARRAY[]::uuid[], ${actor.id}::uuid)
    `;
    await tx.impoundPaymentRef.create({ data: {
      ...scope, intent_id: snapshot.intentId, provider: "stripe", payment_connection_id: connection.id,
    } });
    await tx.$executeRaw`
      INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency)
      VALUES (${tenantId}::uuid, ${process.id}::uuid, 'ADDITIONAL', 1, 100, 100, 'BRL')
    `;
    await writeLedgerInTx(tx, snapshot);
    if (seededChargeId) {
      // Estado local após aceite no provedor. Margem fica fora do despacho comum.
      await tx.impoundPaymentLedger.updateMany({
        where: { ...scope, id: snapshot.id }, data: { provider_charge_id: seededChargeId },
      });
      await tx.impoundPaymentIntent.updateMany({
        where: { ...scope, id: snapshot.intentId }, data: { external_charge_id: seededChargeId },
      });
      await tx.patioChargeOutbox.updateMany({
        where: { ...scope, ledger_id: snapshot.id }, data: { status: "DONE", attempts: 1 },
      });
    } else {
      await tx.patioChargeOutbox.updateMany({
        where: { ...scope, ledger_id: snapshot.id }, data: { next_attempt_at: queuedAt },
      });
    }
    return snapshot;
  });

  // Restringe a enumeração global à fixture sem substituir o claim, o lease
  // ou as escritas transacionais do repositório.
  const scopedDispatchDb = new Proxy(dispatchDb, {
    get(target, key) {
      const value = Reflect.get(target, key) as unknown;
      if (typeof value !== "function") return value;
      if (key !== "$queryRaw") return value.bind(target);
      return async (query: TemplateStringsArray, ...values: unknown[]) => {
        assert.match(query.join(""), /SELECT DISTINCT tenant_id FROM patio_charge_outbox/);
        const candidates = await target.$queryRaw<Array<{ tenant_id: string }>>(query, ...values);
        return candidates.filter(candidate => candidate.tenant_id === tenantId);
      };
    },
  });
  const repo = new PrismaPatioChargeRepository(scopedDispatchDb);
  const intents = new RlsPrismaImpoundPaymentRepository(db);
  const runner = new PrismaSettlementUnitRunner(db);
  const consumer = composePatioSettlement({
    runner,
    resolveReference: intents.resolveImpoundPaymentReference.bind(intents),
    async findIntent(organizationId, intentId) {
      const intent = await intents.findById(organizationId, intentId);
      await options.afterIntentRead?.();
      return intent;
    },
    now: () => registeredAt,
    persistStripeFee: true,
    payoutAllocation: "outside_provider",
  });

  const transport = stripeTransport(t, mark);
  const dispatch = (now = queuedAt) => runPatioChargeDispatch({ repo, ports: { stripe: transport.stripe }, now: () => now });
  const queue = () => withTenantRls(db, tenantId, tx => tx.patioChargeOutbox.findFirstOrThrow({
    where: { ...scope, ledger_id: ledger.id },
  }));
  const sendState = () => withTenantRls(db, tenantId, async tx => ({
    ledger: await tx.impoundPaymentLedger.findFirstOrThrow({ where: { ...scope, id: ledger.id } }),
    intent: await tx.impoundPaymentIntent.findFirstOrThrow({ where: { ...scope, id: ledger.intentId } }),
  }));
  const rows = () => withTenantRls(db, tenantId, async tx => ({
    titles: await tx.financialTitle.findMany({ where: scope, orderBy: { id: "asc" } }),
    acts: await tx.impoundManualSettlement.findMany({ where: scope, orderBy: { id: "asc" } }),
    receipts: await tx.impoundPaymentReceipt.findMany({ where: scope, orderBy: { id: "asc" } }),
    entries: await tx.financialEntry.findMany({ where: scope, orderBy: { id: "asc" } }),
    events: await tx.impoundPaymentMoneyEvent.findMany({ where: scope, orderBy: { id: "asc" } }),
    adjustments: await tx.billingProviderReconciliation.findMany({ where: scope, orderBy: { id: "asc" } }),
  }));
  const notice = (sessionId: string, paidCents: number): TrustedImpoundPayment => ({
    tenantId, intentId: ledger.intentId, provider: "stripe", receivedAt: registeredAt,
    externalEventId: "evt_" + mark, externalResourceId: sessionId, paidCents, providerPaidAt: paidAt,
    stripeCharge: {
      intentId: "pi_" + mark, chargeId: "ch_" + mark, method: "pix", ledgerReference: ledger.externalReference,
      adjustmentPending: false, feeMovementId: "txn_" + mark,
    },
  });
  const obligation = (settlementId: string) => runner.run(tenantId, unit =>
    readStripe05bObligation({ tenantId, unit }, settlementId));
  return { ledger, repo, transport, dispatch, queue, sendState, rows, notice, obligation, reconcile: consumer.reconcileTrustedImpoundPayment };
}

type CheckoutSession = {
  id: string;
  status: "open";
  url: string;
  currency: "brl";
  amount_total: number;
  metadata: { external_reference: string | null; ledger_reference: string | null };
};

function stripeTransport(t: TestContext, mark: string) {
  const sessions = new Map<string, CheckoutSession>();
  const keys: string[] = [];
  let beforeAcceptance = false;
  t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const path = new URL(input).pathname;
    if (init?.method === "POST" && path.endsWith("/customers")) return Response.json({ id: "cus_" + mark });
    if (init?.method === "GET" && (path.endsWith("/checkout/sessions") || path.endsWith("/payment_intents/search"))) {
      // O retry não encontra a sessão na listagem e realmente precisa enviar
      // outro POST. O provedor só deduplica esse envio pela chave.
      return Response.json({ data: [], has_more: false });
    }
    assert.ok(init?.method === "POST");
    assert.ok(path.endsWith("/checkout/sessions"), path);
    const key = new Headers(init.headers).get("Idempotency-Key");
    assert.ok(key);
    keys.push(key);
    if (beforeAcceptance) return Response.json({}, { status: 503 });

    const existing = sessions.get(key);
    if (existing) return Response.json(existing);

    assert.ok(typeof init.body === "string");
    const form = new URLSearchParams(init.body);
    const id = "cs_" + mark + "_" + (sessions.size + 1);
    const session: CheckoutSession = {
      id, status: "open", url: "https://checkout.stripe.com/" + id, currency: "brl",
      amount_total: Number(form.get("line_items[0][price_data][unit_amount]")),
      metadata: {
        external_reference: form.get("metadata[external_reference]"),
        ledger_reference: form.get("metadata[ledger_reference]"),
      },
    };
    sessions.set(key, session);
    return Response.json(session);
  });
  const http = new BillingHttpClient({
    provider: "stripe", environment: "sandbox", channelEnabled: true, allowLocalHosts: false, nodeEnv: "test",
  });
  const stripe = new StripePaymentAdapter(http, async () => "sk_test_boundary", () => queuedAt, "https://example.invalid/return");
  return { stripe, sessions, keys, refuseBeforeAcceptance() { beforeAcceptance = true; } };
}

test("T-F2-09 · falha antes do aceite preserva título, baixa, recibo e lançamento", async t => {
  const w = await fixture(t);
  const before = await w.rows();
  const beforeSend = await w.sendState();
  const beforeQueue = await w.queue();
  w.transport.refuseBeforeAcceptance();

  const report = await w.dispatch();

  assert.equal(report.processed, 1);
  assert.equal(report.outcomes.retry, 1);
  assert.deepEqual(w.transport.keys, [w.ledger.externalReference]);
  assert.equal(w.transport.sessions.size, 0);
  assert.deepEqual(await w.rows(), before);
  assert.deepEqual(await w.sendState(), beforeSend);
  const retry = await w.queue();
  assert.equal(retry.id, beforeQueue.id);
  assert.equal(retry.status, "PENDING");
  assert.equal(retry.attempts, beforeQueue.attempts + 1);
  assert.equal(retry.lease_until, null);
  assert.ok(retry.next_attempt_at > beforeQueue.next_attempt_at);
});

test("T-F2-10 · aceite, falha local e reenvio com a mesma identidade produzem uma quitação", async t => {
  const w = await fixture(t);
  const before = await w.rows();
  const markDone = w.repo.markDone.bind(w.repo);
  const accepted: string[] = [];
  t.mock.method(w.repo, "markDone", (...args: Parameters<typeof markDone>) => {
    accepted.push(args[2].providerChargeId);
    if (accepted.length === 1) throw Object.assign(new Error("Confirmação local indisponível"), { code: "local_confirmation_lost" });
    return markDone(...args);
  });

  assert.equal((await w.dispatch()).outcomes.retry, 1);
  const retry = await w.queue();
  assert.equal(retry.status, "PENDING");
  assert.equal(retry.last_error_code, "local_confirmation_lost");
  assert.equal(w.transport.sessions.size, 1);
  const [first] = accepted;
  assert.ok(first);
  assert.equal((await w.sendState()).ledger.provider_charge_id, null);
  assert.equal((await w.sendState()).intent.external_charge_id, null);
  assert.deepEqual(await w.rows(), before);

  assert.equal((await w.dispatch(retry.next_attempt_at)).outcomes.sent, 1);
  assert.deepEqual(w.transport.keys, [w.ledger.externalReference, w.ledger.externalReference]);
  assert.deepEqual(accepted, [first, first]);
  assert.equal(w.transport.sessions.size, 1);
  const done = await w.queue();
  assert.equal(done.status, "DONE");
  assert.equal(done.attempts, 2);
  const sent = await w.sendState();
  assert.equal(sent.ledger.provider_charge_id, first);
  assert.equal(sent.intent.external_charge_id, first);
  assert.deepEqual(await w.rows(), before);

  const fact = w.notice(first, w.ledger.amountCents);
  assert.equal(await w.reconcile(fact), "applied");
  const settled = await w.rows();
  assert.equal(settled.acts.length, 1);
  assert.equal(settled.receipts.length, 1);
  assert.equal(settled.titles.length, 1);
  assert.equal(settled.entries.length, 1);
  assert.equal(settled.events.length, 1);
  assert.equal(settled.receipts[0].applied_service_cents, BigInt(w.ledger.serviceDueCents));
  assert.equal(settled.receipts[0].held_service_cents, 0n);
  assert.equal(settled.receipts[0].external_charge_id, fact.stripeCharge?.chargeId);
  assert.equal(await w.reconcile({ ...fact, externalEventId: fact.externalEventId + "_replay" }), "applied");
  assert.deepEqual(await w.rows(), settled);
});

async function assertDuplicateCapture(t: TestContext, withMargin: boolean) {
  let releaseReads!: () => void;
  const bothRead = new Promise<void>(resolve => { releaseReads = resolve; });
  t.after(() => releaseReads());
  let readers = 0;
  const w = await fixture(t, {
    chargeWithMarginAlreadyAccepted: withMargin,
    async afterIntentRead() {
      if (++readers === 2) releaseReads();
      await bothRead;
    },
  });
  if (!withMargin) assert.equal((await w.dispatch()).outcomes.sent, 1);
  const { ledger } = await w.sendState();
  assert.ok(ledger.provider_charge_id);

  const fact = w.notice(ledger.provider_charge_id, w.ledger.amountCents);
  const outcomes = await Promise.all([
    w.reconcile(fact),
    w.reconcile({ ...fact, externalEventId: fact.externalEventId + "_second" }),
  ]);
  assert.deepEqual(outcomes, ["applied", "applied"]);
  assert.equal(readers, 2);

  const state = await w.rows();
  assert.equal(state.acts.length, 1);
  assert.equal(state.receipts.length, 1);
  assert.equal(state.titles.length, 1);
  assert.equal(state.entries.length, 1);
  assert.equal(state.events.length, 1);
  assert.deepEqual(
    [state.events[0].gross_cents, state.receipts[0].applied_service_cents, state.receipts[0].held_service_cents],
    [BigInt(w.ledger.amountCents), 10_000n, 0n],
  );
  assert.equal(Number(state.entries[0].amount), 100);
  const obligation = await w.obligation(state.acts[0].id);
  assert.ok(obligation);
  assert.equal(obligation.obligationKey, `stripe05b:v1:${w.ledger.tenantId}:${ledger.id}:${state.acts[0].id}`);
  assert.deepEqual(
    Object.fromEntries(obligation.parts.map(part => [part.kind, part.amountCents])),
    withMargin ? { YARD: 8_000, MANAGER: 2_000, PLATFORM_MARGIN: 250 } : { YARD: 8_000, MANAGER: 2_000 },
  );
  assert.deepEqual(obligation.allocatedFactKeys, [state.events[0].provider_fact_key]);
}

test("T-F2-05 · dois avisos da mesma captura deixam uma baixa e uma obrigação de repasse", { timeout: 30_000 },
  t => assertDuplicateCapture(t, false));

test("T-F2-05-MARGEM · captura duplicada de cobrança aceita preserva a divisão com PLATFORM_MARGIN", { timeout: 30_000 },
  t => assertDuplicateCapture(t, true));

test("T-F2B-05 · prova incompleta não quita e confirmação abaixo do bruto registra ingresso retido", async t => {
  const w = await fixture(t, { chargeWithMarginAlreadyAccepted: true });
  assert.ok(w.ledger.platformMarginCents > 0);
  const { ledger: sent } = await w.sendState();
  assert.ok(sent.provider_charge_id);
  const paidCents = w.ledger.amountCents - 1;
  const fact = w.notice(sent.provider_charge_id, paidCents);

  const before = await w.rows();
  const { stripeCharge, ...incomplete } = fact;
  assert.ok(stripeCharge);
  assert.equal(await w.reconcile(incomplete), "pending_reconciliation");
  assert.deepEqual(await w.rows(), before);

  assert.equal(await w.reconcile(fact), "pending_reconciliation");
  const held = await w.rows();
  assert.deepEqual(held.acts, before.acts);
  assert.deepEqual(held.titles, before.titles);
  assert.deepEqual(held.adjustments, before.adjustments);
  assert.equal(held.receipts.length, 1);
  assert.equal(held.receipts[0].held_reason, "amount_short");
  assert.equal(held.receipts[0].applied_service_cents, 0n);
  assert.equal(held.receipts[0].next_act_n, 1);
  assert.equal(held.receipts[0].held_service_cents, BigInt(paidCents));
  assert.equal(held.events.length, 1);
  assert.equal(held.events[0].kind, "capture");
  assert.equal(held.events[0].gross_cents, BigInt(paidCents));
  assert.deepEqual(held.entries, before.entries);
  assert.equal(held.events[0].entry_id, null);
  assert.equal((await w.sendState()).intent.status, "funds_held");
});
