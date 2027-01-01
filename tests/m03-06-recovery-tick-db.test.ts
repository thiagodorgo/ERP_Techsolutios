import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";

import express from "express";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaSettlementUnitRunner } from "../src/modules/charging/charge-prisma.repository.js";
import { PrismaFinancialPeriodCloseStore } from "../src/modules/financial-period-closes/financial-period-close-prisma.repository.js";
import { FinancialPeriodCloseService } from "../src/modules/financial-period-closes/financial-period-close.service.js";
import { RlsPrismaImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment-prisma.repository.js";
import { RECOVERY_SCAN_COMPLETE, RECOVERY_SCAN_READ, RECOVERY_SCAN_START, RECOVERY_TICK_BUDGET_MS } from "../src/modules/impound-payments/impound-payment.recovery.js";
import { PrismaImpoundPaymentRecoveryRepository } from "../src/modules/impound-payments/impound-payment.recovery.prisma.js";
import { PrismaPatioChargeRepository } from "../src/modules/impound-payments/patio-charge.prisma.js";
import { PATIO_CHARGE_KIND, type PatioChargeOutboxRow } from "../src/modules/impound-payments/patio-charge.repository.js";
import { InMemoryStatementChargeRepository } from "../src/modules/subscription-billing/charges/charges.repository.js";
import * as jobs from "../src/modules/subscription-billing/outbox/channel.jobs.js";
import { composePatioRecovery, composePatioSettlement } from "../src/modules/subscription-billing/outbox/channel.runtime.js";
import { InMemoryOutboxRepository } from "../src/modules/subscription-billing/outbox/outbox.repository.js";
import { BillingHttpClient, type BillingHttpRequest } from "../src/modules/subscription-billing/providers/http/billing-http.client.js";
import { StripePaymentAdapter } from "../src/modules/subscription-billing/providers/payment/stripe/stripe.adapter.js";
import { InMemoryStatementRepository } from "../src/modules/subscription-billing/statements/statement.repository.js";
import { StatementSettlementService } from "../src/modules/subscription-billing/statements/statement-settlement.service.js";
import { StatementService } from "../src/modules/subscription-billing/statements/statement.service.js";
import { createBillingPollPendingJobHandler } from "../src/modules/subscription-billing/subscription-billing.jobs.js";
import { InMemoryStatementRefRepository } from "../src/modules/subscription-billing/webhooks/statement-refs.repository.js";
import { createSubscriptionBillingWebhookRouter } from "../src/modules/subscription-billing/webhooks/subscription-billing.webhook.routes.js";
import { PrismaWebhookEventRepository } from "../src/modules/subscription-billing/webhooks/webhook-events.prisma.js";
import { createWebhookRateLimiter } from "../src/modules/subscription-billing/webhooks/webhook.rate-limit.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const configuredDatabaseUrl = process.env.DATABASE_URL;
assert.ok(configuredDatabaseUrl, "DATABASE_URL é obrigatória.");
const databaseUrl = configuredDatabaseUrl;
const admin = createPrismaClient(databaseUrl);
test.after(() => admin.$disconnect());

const paidAt = new Date("2027-02-01T01:40:00Z"); // 31/01 em São Paulo
const started = new Date("2027-02-02T12:00:00Z");
const created = new Date("2027-01-30T12:00:00Z");
const expires = new Date("2027-02-02T13:00:00Z");
const due = new Date("2027-02-02T11:30:00Z");

async function seed(db: typeof admin, nextCheckAt: Date, tenantId?: string) {
  const mark = randomUUID();
  const tenant = tenantId ?? (await db.tenant.create({ data: { name: mark, slug: mark }, select: { id: true } })).id;
  return withTenantRls(db, tenant, async tx => {
    const [actor] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO users (tenant_id, name, email, status)
      VALUES (${tenant}::uuid, 'Operador', ${mark + "@example.invalid"}, 'active') RETURNING id
    `;
    const [account] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO financial_accounts (tenant_id, name) VALUES (${tenant}::uuid, ${mark}) RETURNING id
    `;
    const fixtureBranchId = await insertFilialSql(tx, tenant);
    const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id, name, address, financial_account_id, branch_id)
      VALUES (${tenant}::uuid, ${mark}, 'Rua', ${account.id}::uuid, ${fixtureBranchId}::uuid) RETURNING id
    `;
    const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
      VALUES (${tenant}::uuid, ${mark}, 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id
    `;
    const [process] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, yard_id, owner_name, vehicle_plate, vehicle_model, vehicle_color, origin_authority, vehicle_unidentified, unidentified_reason, status)
      VALUES (${tenant}::uuid, ${profile.id}::uuid, ${yard.id}::uuid, 'Pessoa proprietaria', 'ABC1D23', 'Modelo sintetico', 'Prata', 'Autoridade', true, 'Aguardando vistoria', 'ACTIVE_CUSTODY') RETURNING id
    `;
    const connection = (await tx.paymentConnection.findFirst({ where: { tenant_id: tenant, provider: "stripe" } })) ??
      (await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO payment_connections (tenant_id, provider, scope, methods)
        VALUES (${tenant}::uuid, 'stripe', 'organization', ARRAY['pix']) RETURNING id
      `)[0];
    await tx.$executeRaw`
      INSERT INTO provider_connections (id, tenant_id, kind, provider, environment, label, status, created_by)
      VALUES (${connection.id}::uuid, ${tenant}::uuid, 'payment', 'stripe', 'sandbox', 'Stripe teste', 'active', gen_random_uuid())
      ON CONFLICT (id) DO NOTHING
    `;
    const [intent] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_payment_intents (tenant_id, process_id, amount, methods, payer_name, payer_document,
        provider, payment_connection_id, expires_at, settled_charge_ids, created_by, created_at)
      VALUES (${tenant}::uuid, ${process.id}::uuid, 11, ARRAY['pix'], 'Pagador', '00000000000',
        'stripe', ${connection.id}::uuid, ${expires}, ARRAY[]::uuid[], ${actor.id}::uuid, ${created}) RETURNING id
    `;
    await tx.$executeRaw`
      INSERT INTO impound_payment_refs (intent_id, tenant_id, provider, payment_connection_id, next_check_at, created_at)
      VALUES (${intent.id}::uuid, ${tenant}::uuid, 'stripe', ${connection.id}::uuid, ${nextCheckAt}, ${created})
    `;
    await tx.$executeRaw`
      INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency)
      VALUES (${tenant}::uuid, ${process.id}::uuid, 'ADDITIONAL', 1, 10, 10, 'BRL')
    `;
    await tx.$executeRaw`
      INSERT INTO billing_provider_configs (provider, kind) VALUES ('stripe', 'payment') ON CONFLICT (provider) DO NOTHING
    `;
    const [tariff] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO billing_provider_tariffs (provider, currency, payment_method, card_region, installment_count,
        fixed_fee_cents, percentage_rate_micros, calculation_rule, effective_from)
      VALUES ('stripe', 'BRL', 'pix', 'not_applicable', 0, 100, 0, 'gross_up_minimum_net_v1', clock_timestamp()) RETURNING id
    `;
    const ledgerReference = "pcl_" + mark;
    const [ledger] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_payment_ledgers (tenant_id, yard_id, intent_id, operation, provider, external_reference,
        service_due_cents, platform_margin_rate_micros, platform_margin_cents, provider_fee_cents, amount_cents,
        tariff_id, tariff_effective_from, tariff_payment_method, tariff_card_region, tariff_installment_count,
        tariff_fixed_fee_cents, tariff_percentage_rate_micros, tariff_calculation_rule, charge_business_at,
        request_fingerprint, created_by)
      VALUES (${tenant}::uuid, ${yard.id}::uuid, ${intent.id}::uuid, 'charge:pix', 'stripe', ${ledgerReference},
        1000, 0, 0, 100, 1100, ${tariff.id}::uuid, ${paidAt}, 'pix', 'not_applicable', 0, 100, 0,
        'gross_up_minimum_net_v1', ${created}, repeat('a', 64), ${actor.id}::uuid) RETURNING id
    `;
    await tx.impoundPaymentLedgerPart.createMany({ data: [
      { tenant_id: tenant, ledger_id: ledger.id, kind: "YARD", amount_cents: 800, recipient_ref: "yard" },
      { tenant_id: tenant, ledger_id: ledger.id, kind: "MANAGER", amount_cents: 200, recipient_ref: "manager" },
    ] });
    const reference = "patio:" + intent.id;
    const queued = await tx.patioChargeOutbox.create({
      data: {
        tenant_id: tenant, ledger_id: ledger.id, kind: PATIO_CHARGE_KIND, reference,
        status: "LEASED", attempts: 1, next_attempt_at: due, lease_until: expires,
      },
    });
    const outbox: PatioChargeOutboxRow = {
      id: queued.id, tenantId: tenant, ledgerId: ledger.id, kind: PATIO_CHARGE_KIND, reference,
      status: "LEASED", attempts: 1, nextAttemptAt: due, leaseUntil: expires, lastErrorCode: null,
    };
    const suffix = mark.replaceAll("-", "");
    return { tenant, account, actor, yard, process, intent, ledger, outbox, reference, ledgerReference, suffix, pi: "pi_" + suffix, ch: "ch_" + suffix };
  });
}

async function exercisePostgresTick(t: TestContext, partial: boolean) {
  const role = await createEphemeralRole(admin, databaseUrl);
  t.after(() => role.drop());
  const db = role.client;
  const f = await seed(db, due);
  const future = await seed(db, expires, f.tenant);
  const withoutResource = await seed(db, due, f.tenant);
  const otherTenant = await seed(db, expires);
  const dispatch = new PrismaPatioChargeRepository(db);
  for (const row of [f, future, otherTenant]) {
    assert.equal(await dispatch.markDone(row.outbox, { attempt: 1 }, { providerChargeId: row.pi }), true);
  }

  const periodActor = { tenantId: f.tenant, userId: f.actor.id, roles: ["tenant_admin" as const], permissions: [] };
  const periods = new FinancialPeriodCloseService(new PrismaFinancialPeriodCloseStore(db));
  await periods.close(periodActor, "2027-01", {});
  const january = await periods.get(periodActor, "2027-01");
  const seconds = (at: Date) => Math.floor(+at / 1000);
  let now = started;
  const metadata = { external_reference: f.reference, ledger_reference: f.ledgerReference };
  const charge = {
    id: f.ch, currency: "brl", payment_intent: f.pi, amount_captured: 1100, paid: true, captured: true,
    amount_refunded: 0, disputed: false, payment_method_details: { type: "pix" },
    balance_transaction: { id: "txn_" + f.suffix, source: f.ch, amount: 1100, fee: 0, currency: "brl" },
  };
  const intent = {
    id: f.pi, currency: "brl", status: "succeeded", amount: 1100, amount_received: 1100,
    latest_charge: charge, metadata,
  };
  const transport = new BillingHttpClient({
    provider: "stripe", environment: "sandbox", channelEnabled: false, allowLocalHosts: false, nodeEnv: "test",
  });
  const secret = "test-webhook-key";
  const stripe = new StripePaymentAdapter(transport, async kind => kind === "webhook_secret" ? secret : "test-api-key",
    () => now, undefined, false);
  const eventId = "evt_paid_" + f.suffix;
  const modeId = "evt_live_" + f.suffix;
  const accountId = "evt_account_" + f.suffix;
  const otherId = "evt_other_" + f.suffix;
  const paidEvent = {
    id: eventId, type: "payment_intent.succeeded", created: seconds(paidAt), livemode: false,
    data: { object: { ...intent, latest_charge: f.ch } },
  };
  const sameSecond = {
    ...paidEvent, id: "evt_same_second_" + f.suffix, type: "charge.captured",
    data: { object: charge },
  };
  const lastPaidAt = new Date(+paidAt + 1_000);
  const earlier = {
    ...sameSecond, id: "evt_first_increment_" + f.suffix,
    data: { object: { ...charge, amount_captured: 500, balance_transaction: null } },
  };
  const later = {
    ...sameSecond, id: "evt_last_increment_" + f.suffix, type: "charge.updated", created: seconds(lastPaidAt),
    data: {
      object: { ...charge, metadata, balance_transaction: "txn_increment_" + f.suffix },
      previous_attributes: { amount_captured: 500 },
    },
  };
  const pageQueries: URLSearchParams[] = [];
  const eventLookups: string[] = [];
  t.mock.method(transport, "request", async (request: BillingHttpRequest) => {
    const url = new URL(request.path, "https://stripe.example.invalid");
    let body: unknown;
    assert.equal(request.method, "GET");
    assert.equal(request.headers?.Authorization, "Bearer test-api-key");
    if (url.pathname === "/events") {
      pageQueries.push(url.searchParams);
      if (!partial && pageQueries.length === 1) now = new Date(+now + RECOVERY_TICK_BUDGET_MS);
      body = url.searchParams.has("starting_after") ? { has_more: false, data: partial ? [earlier] : [sameSecond] } : {
        has_more: true,
        data: [
          partial ? later : paidEvent,
          { ...paidEvent, id: modeId, livemode: true },
          { ...paidEvent, id: accountId, account: "acct_other" },
          { ...sameSecond, id: otherId, data: { object: { ...charge, id: "ch_other", payment_intent: "pi_other" } } },
        ],
      };
    } else if (url.pathname.startsWith("/events/")) {
      const snapshot = [paidEvent, sameSecond, earlier, later].find(row => url.pathname === "/events/" + row.id);
      assert.ok(snapshot);
      eventLookups.push(snapshot.id);
      // Na retomada, o segundo ingresso consome o orçamento antes de reconciliar.
      if (!partial && eventLookups.length === 2) now = new Date(+now + RECOVERY_TICK_BUDGET_MS);
      body = snapshot;
    } else if (url.pathname === "/payment_intents/" + f.pi) body = intent;
    else if (url.pathname === "/charges/" + f.ch) body = charge;
    else if (url.pathname === "/balance_transactions/txn_increment_" + f.suffix) {
      body = { id: "txn_increment_" + f.suffix, source: f.ch, amount: 600, fee: 0, currency: "brl" };
    }
    else if (url.pathname === "/checkout/sessions") body = { has_more: false, data: [] };
    else assert.fail("Consulta Stripe inesperada: " + request.path);
    return { status: 200, headers: {}, json: async <T>() => body as T, text: async () => JSON.stringify(body) };
  });

  const events = new PrismaWebhookEventRepository(db);
  const listStale = events.listStale.bind(events);
  t.mock.method(events, "listStale", async (olderThanMs: number, at: Date) =>
    (await listStale(olderThanMs, at)).filter(event => event.externalReference === f.reference));
  const impound = new RlsPrismaImpoundPaymentRepository(db);
  const resolveReference = impound.resolveImpoundPaymentReference.bind(impound);
  const statements = new InMemoryStatementRepository();
  const service = new StatementService(statements, { resolve: async () => ({ kind: "skip", reason: "no_subscription" }) },
    { record: async () => {} });
  const repairWindows: Array<Parameters<StripePaymentAdapter["listPatioEvents"]>[0]> = [];
  const recovery = composePatioRecovery({
    db, events, resolveReference, now: () => now,
    port: {
      getCharge: stripe.getCharge.bind(stripe),
      readPatioEvent: stripe.readPatioEvent.bind(stripe),
      listPatioEvents(input) {
        if (!input.providerChargeId) return stripe.listPatioEvents(input);
        // A página de B ainda não oferece a composição que falta no incremento.
        repairWindows.push(input);
        return Promise.resolve({ events: [] });
      },
    },
  });
  assert.ok(recovery);
  const deps: jobs.ChannelDeps = {
    events, refs: new InMemoryStatementRefRepository(), ports: {},
    outbox: new InMemoryOutboxRepository({ readStatement: async () => undefined }),
    charges: new InMemoryStatementChargeRepository(),
    statements, settlement: new StatementSettlementService(statements, service), invoiceRecovery: service,
    resolveCustomer: async () => { throw new Error("Desnecessário para reconciliar A"); },
    onAudit: async () => {},
    listTenantIds: async () => [f.tenant, otherTenant.tenant],
    patioDispatch: { repo: dispatch, ports: { stripe } },
    patioRecovery: recovery,
    resolveImpoundPaymentReference: resolveReference,
    impoundPayments: composePatioSettlement({
      runner: new PrismaSettlementUnitRunner(db), resolveReference, findIntent: impound.findById.bind(impound),
      now: () => now, persistStripeFee: true, payoutAllocation: "outside_provider",
    }),
    now: () => now,
  };
  const scheduled: Array<{ name: string; payload: unknown }> = [];
  let poll: Awaited<ReturnType<typeof jobs.runBillingPollPending>> | undefined;
  const handler = createBillingPollPendingJobHandler({
    enabled: () => true,
    load: async () => ({ deps, jobs: { ...jobs, runBillingPollPending: async (...args) => (poll = await jobs.runBillingPollPending(...args)) } }),
    enqueue: async (name, _delayMs, payload) => { scheduled.push({ name, payload }); },
  });
  await handler({}, {} as never);
  assert.deepEqual(scheduled, [{
    name: "billing.poll-pending", payload: { patioTenantCursor: partial ? otherTenant.tenant : f.tenant },
  }]); // Sem parcial, a primeira consulta consome a batida inteira na organização vencida.
  assert.deepEqual(poll?.failures, []);
  if (partial) {
    assert.deepEqual(pageQueries.map(q => q.get("starting_after")), [null, otherId]);
    assert.deepEqual(pageQueries.map(q => q.get("created[lte]")), [String(seconds(started)), String(seconds(started))]);
    // Dois ingressos, depois as reconciliações. O predecessor pendente volta assim que o seguinte é aplicado.
    assert.deepEqual(eventLookups, [earlier.id, later.id, earlier.id, later.id, earlier.id]);
    assert.equal(poll?.outcomes.pending_reconciliation, 1);
    assert.equal(poll?.outcomes.settled, 2);
    assert.equal((await events.find("stripe", earlier.id))?.status, "processed");
    assert.equal((await events.find("stripe", later.id))?.status, "processed");

    now = new Date(+started + 31 * 60_000);
    await handler({ patioTenantCursor: poll?.patioTenantCursor }, {} as never);
    assert.deepEqual(poll?.failures, []);
    assert.deepEqual(poll?.outcomes, {}, "A já terminou; só B segue agendada e nenhum evento é reaplicado");
    assert.equal(eventLookups.length, 5);
    assert.ok(repairWindows.length > 0);
    for (const window of repairWindows) {
      assert.equal(window.providerIntentId, f.pi);
      assert.equal(window.providerChargeId, f.ch);
    }
    assert.equal((await events.find("stripe", earlier.id))?.status, "processed");
    assert.deepEqual(pageQueries.map(q => q.get("starting_after")), [null, otherId]);
  } else {
    assert.deepEqual(poll?.outcomes, {});
    const checkpoint = await db.impoundPaymentRef.findFirstOrThrow({ where: { tenant_id: f.tenant, intent_id: f.intent.id } });
    assert.equal(checkpoint.recovery_cursor, otherId + "|" + JSON.stringify([
      { eventId, occurredAt: paidAt.toISOString(), received: true },
    ]));
    assert.deepEqual(checkpoint.recovery_scan_through, started);
    assert.equal(checkpoint.recovery_claim_token, null);
    assert.equal(checkpoint.recovery_claim_until, null);
    assert.equal(checkpoint.recovery_closed_at, null);
    assert.deepEqual(pageQueries.map(q => q.get("starting_after")), [null]);
    assert.deepEqual(eventLookups, [eventId]);
    assert.equal((await events.find("stripe", eventId))?.status, "received");
    assert.equal(await events.find("stripe", sameSecond.id), undefined);

    now = new Date(+now + 15 * 60_000);
    await handler({ patioTenantCursor: poll?.patioTenantCursor }, {} as never);
    assert.deepEqual(poll?.failures, []);
    assert.deepEqual(poll?.outcomes, {});
    const position = await db.impoundPaymentRef.findFirstOrThrow({ where: { tenant_id: f.tenant, intent_id: f.intent.id } });
    assert.equal(position.recovery_cursor, "read|" + JSON.stringify([
      { eventId, occurredAt: paidAt.toISOString(), received: true },
      { eventId: sameSecond.id, occurredAt: paidAt.toISOString(), received: true },
    ]), "a posição dos dois ingressos é durável");
    assert.equal(position.recovery_claim_token, null);
    assert.equal(position.recovery_closed_at, null);
    assert.deepEqual(eventLookups, [eventId, sameSecond.id]);
    assert.equal(poll?.patioTenantCursor, f.tenant, "a outra organização foi visitada antes e o segundo ingresso consumiu a batida");

    await handler({ patioTenantCursor: poll?.patioTenantCursor }, {} as never);
    assert.deepEqual(poll?.failures, []);
    assert.equal(poll?.outcomes.settled, 2);
    assert.deepEqual(pageQueries.map(q => q.get("starting_after")), [null, otherId]);
    assert.deepEqual(pageQueries.map(q => q.get("created[lte]")), Array(2).fill(String(seconds(started))));
    assert.deepEqual(eventLookups, [eventId, sameSecond.id, eventId, sameSecond.id]);
    assert.equal(poll?.patioTenantCursor, f.tenant);
  }

  const read = () => withTenantRls(db, f.tenant, async tx => ({
    entries: await tx.financialEntry.findMany({ where: { tenant_id: f.tenant, account_id: f.account.id } }),
    titles: await tx.financialTitle.findMany({ where: { tenant_id: f.tenant } }),
    acts: await tx.impoundManualSettlement.findMany({ where: { tenant_id: f.tenant, payment_intent_id: f.intent.id } }),
    receipts: await tx.impoundPaymentReceipt.findMany({ where: { tenant_id: f.tenant, intent_id: f.intent.id } }),
    facts: await tx.impoundPaymentMoneyEvent.findMany({ where: { tenant_id: f.tenant, receipt: { intent_id: f.intent.id } } }),
    fee: await tx.billingProviderReconciliation.findFirst({ where: { tenant_id: f.tenant, ledger_id: f.ledger.id } }),
  }));
  const before = await read();
  assert.equal(before.entries.length, partial ? 2 : 1);
  assert.ok(before.entries.every(entry => entry.competencia === "2027-02"));
  assert.equal(before.entries.reduce((sum, entry) => sum + Number(entry.amount), 0), 10);
  assert.equal(before.titles.length, 1);
  assert.equal(before.acts.length, 1);
  assert.equal(before.acts[0]?.posting_date?.toISOString().slice(0, 10), "2027-02-01");
  assert.equal(before.receipts.length, 1);
  assert.deepEqual(before.receipts[0]?.provider_paid_at, paidAt);
  assert.deepEqual(before.facts.map(fact => fact.occurred_at.toISOString()).sort(),
    (partial ? [paidAt, lastPaidAt] : [paidAt]).map(at => at.toISOString()));
  assert.equal(before.fee?.actual_provider_fee_cents, partial ? null : 0);
  assert.deepEqual(await periods.get(periodActor, "2027-01"), january);
  const refs = await db.impoundPaymentRef.findMany({
    where: { tenant_id: f.tenant, intent_id: { in: [f.intent.id, future.intent.id, withoutResource.intent.id] } },
  });
  const ref = refs.find(row => row.intent_id === f.intent.id);
  assert.deepEqual(ref?.recovery_closed_at, partial ? null : now);
  if (partial) assert.ok(ref?.next_check_at && ref.next_check_at > now, "B continua agendada enquanto faltar composição");
  assert.equal(ref?.recovery_cursor, partial ? RECOVERY_SCAN_COMPLETE : null);
  assert.equal(ref?.recovery_claim_token, null);
  for (const row of [future, withoutResource]) {
    const untouched = refs.find(ref => ref.intent_id === row.intent.id);
    assert.equal(untouched?.recovery_closed_at, null);
    assert.equal(untouched?.recovery_attempts, 0);
  }
  const lateEvent = partial ? later : paidEvent;
  const original = await events.find("stripe", lateEvent.id);
  assert.ok(original);
  assert.equal(original.status, "processed");
  assert.equal(original.provenance, "stripe_api");
  assert.equal(original.signatureOk, false);

  const enqueued: unknown[] = [];
  const app = express();
  app.use("/webhooks/billing", createSubscriptionBillingWebhookRouter({
    events, limiter: createWebhookRateLimiter(), enqueueReconcile: async input => { enqueued.push(input); },
    resolveTarget: async () => ({
      provider: "stripe",
      async verify({ headers, rawBody }) {
        const valid = await stripe.verifyWebhook({ headers, rawBody, query: {} });
        return { ok: valid.ok, eventId: valid.eventId, externalReference: valid.externalReference, externalResourceId: valid.chargeId };
      },
    }),
    now: () => new Date(+now + 60_000),
  }));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const rawBody = JSON.stringify(lateEvent);
    const timestamp = seconds(now);
    const signature = createHmac("sha256", secret).update(timestamp + "." + rawBody).digest("hex");
    const res = await fetch("http://127.0.0.1:" + (server.address() as AddressInfo).port + "/webhooks/billing/stripe", {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": "t=" + timestamp + ",v1=" + signature },
      body: rawBody,
    });
    assert.equal(res.status, 200);
    await res.text();
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
  assert.deepEqual(enqueued, []);
  assert.deepEqual(await events.find("stripe", lateEvent.id), original);
  assert.deepEqual(await read(), before);
}

test("T-1/T-2 · despacho F1a, tick paginado, ON-1 e webhook assinado tardio no PostgreSQL", { timeout: 900_000 }, t =>
  exercisePostgresTick(t, false));

test("T-2 · incremento apresentado antes do predecessor é aplicado em ordem após ler as duas páginas", { timeout: 900_000 }, t =>
  exercisePostgresTick(t, true));

test("G6 · leitura nova leva o evento não aplicado e o estorno não abandona a leitura aberta", { timeout: 300_000 }, async t => {
  const role = await createEphemeralRole(admin, databaseUrl);
  t.after(() => role.drop());
  const db = role.client;
  const f = await seed(db, due);
  assert.equal(await new PrismaPatioChargeRepository(db).markDone(f.outbox, { attempt: 1 }, { providerChargeId: f.pi }), true);
  let now = started;
  const repo = new PrismaImpoundPaymentRecoveryRepository(db, () => now);
  const row = () => db.impoundPaymentRef.findFirstOrThrow({ where: { tenant_id: f.tenant, intent_id: f.intent.id } });
  const listed = { eventId: "evt_paid_" + f.suffix, occurredAt: paidAt.toISOString() };
  const stored = (cursor: string) => cursor + "|" + JSON.stringify([listed]);

  const first = await repo.claimNext(f.tenant);
  assert.ok(first && first.kind === "A" && !first.scan);
  const window = { from: created, through: now };
  assert.equal(await repo.checkpointPage(first, { ...window, cursor: RECOVERY_SCAN_READ, events: [listed] }, null), true);
  // Troca de leitura: sem o marcador vigente, a gravação é recusada e nada se perde.
  const carried = { ...window, cursor: RECOVERY_SCAN_START, events: [listed] };
  assert.equal(await repo.finish(first, { kind: "retry", scan: carried, after: "evt_page_antiga" }), false);
  assert.equal((await row()).recovery_cursor, stored(RECOVERY_SCAN_READ));
  assert.equal(await repo.finish(first, { kind: "retry", scan: carried, after: RECOVERY_SCAN_READ }), true);
  assert.equal((await row()).recovery_cursor, stored(RECOVERY_SCAN_START));

  now = (await row()).next_check_at!;
  const second = await repo.claimNext(f.tenant);
  assert.deepEqual(second?.scan, carried);
  // Com o marcador inicial, a janela pode ser refeita; os eventos seguem os mesmos.
  const renewed = { ...carried, through: now };
  assert.equal(await repo.checkpointPage(second!, renewed, RECOVERY_SCAN_START), true);
  assert.deepEqual((await row()).recovery_scan_through, now);
  const page = { ...renewed, cursor: "evt_page_" + f.suffix };
  assert.equal(await repo.checkpointPage(second!, page, RECOVERY_SCAN_START), true);
  assert.equal(await repo.checkpointPage(second!, { ...page, from: paidAt, cursor: RECOVERY_SCAN_READ }, page.cursor), false,
    "depois da primeira página, a janela não muda");
  assert.equal(await repo.finish(second!, { kind: "retry", scan: page }), true);

  const reversed = await withTenantRls(db, f.tenant, tx => tx.impoundPaymentIntent.updateMany({
    where: { tenant_id: f.tenant, id: f.intent.id },
    data: { status: "reversed", paid_amount: 11, applied_amount: 0, refunded_amount: 11, reversed_at: now },
  }));
  assert.equal(reversed.count, 1);
  now = (await row()).next_check_at!;
  assert.deepEqual(await repo.oldestDue(f.tenant), now);
  const third = await repo.claimNext(f.tenant);
  assert.equal(third?.kind, "A");
  assert.deepEqual(third?.scan, page);
  assert.equal(await repo.finish(third!, { kind: "retry", scanPhase: "watch" }), true);
  now = (await row()).next_check_at!;
  assert.equal(await repo.claimNext(f.tenant), null, "sem leitura aberta, a intenção revertida não é vigiada");
});
