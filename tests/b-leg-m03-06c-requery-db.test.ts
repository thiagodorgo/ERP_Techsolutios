import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";

import { prisma as admin } from "../src/database/prisma.js";
import { withTenantRls } from "../src/database/rls.js";
import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";
import { M03_POWER_PERMISSIONS, M03_SCREEN_PERMISSIONS } from "../src/modules/charging/m03-access.contract.js";
import { PrismaSettlementUnitRunner } from "../src/modules/charging/charge-prisma.repository.js";
import type { SettlementUnitRunner } from "../src/modules/charging/charge.types.js";
import { RlsPrismaImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment-prisma.repository.js";
import type { OnlinePaymentInput } from "../src/modules/impound-payments/impound-payment.online-apply.js";
import { createImpoundPaymentRouter } from "../src/modules/impound-payments/impound-payment.routes.js";
import { buildPrismaImpoundPaymentService } from "../src/modules/impound-payments/impound-payment.service.js";
import { ImpoundPaymentError } from "../src/modules/impound-payments/impound-payment.types.js";
import { composePatioRequery, composePatioSettlement } from "../src/modules/subscription-billing/outbox/channel.runtime.js";
import type { PaymentProviderPort } from "../src/modules/subscription-billing/providers/payment/payment-provider.port.js";
import { InMemoryStatementRepository } from "../src/modules/subscription-billing/statements/statement.repository.js";
import { StatementService } from "../src/modules/subscription-billing/statements/statement.service.js";
import { StatementSettlementService } from "../src/modules/subscription-billing/statements/statement-settlement.service.js";
import { reconcileWebhookEvent } from "../src/modules/subscription-billing/webhooks/reconcile.service.js";
import { InMemoryStatementRefRepository } from "../src/modules/subscription-billing/webhooks/statement-refs.repository.js";
import { PrismaWebhookEventRepository } from "../src/modules/subscription-billing/webhooks/webhook-events.prisma.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { withSignedF1Webhook } from "./helpers/m05-03-signed-webhook.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

let db = admin;
let runtime: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
test.before(async () => {
  const [role] = await admin.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
    SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
  `;
  if (role?.rolsuper || role?.rolbypassrls) {
    assert.ok(process.env.DATABASE_URL);
    runtime = await createEphemeralRole(admin, process.env.DATABASE_URL);
    db = runtime.client;
  }
});
test.after(async () => {
  try {
    await runtime?.drop();
  } finally {
    await admin.$disconnect();
  }
});

const paidAt = new Date("2027-02-13T15:00:00Z");
// Bruto congelado do repasse, sem a tarifa Stripe de 100 centavos.
// O esperado da baixa é o total cobrado no livro (serviço 1000 + tarifa 100).
const payoutGrossCents = 1100;
const registeredAt = new Date("2027-02-14T15:00:00Z");

async function fixture(chargeAmount = 10, seedPayoutCharge = false) {
  const mark = randomUUID();
  const resourceId = "pi_" + mark;
  const [tenant] = await db.$queryRaw<Array<{ id: string }>>`INSERT INTO tenants (name, slug) VALUES (${mark}, ${mark}) RETURNING id`;
  const tenantId = tenant.id;
  const fixtures = await withTenantRls(db, tenantId, async tx => {
    const [actor] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO users (tenant_id, name, email, status) VALUES (${tenantId}::uuid, 'Operador', ${mark + "@example.invalid"}, 'active') RETURNING id
    `;
    const [account] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO financial_accounts (tenant_id, name) VALUES (${tenantId}::uuid, 'Pátio') RETURNING id
    `;
    const [branch] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO branches (tenant_id, name, code) VALUES (${tenantId}::uuid, 'Filial', 'F1') RETURNING id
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
      INSERT INTO impound_processes (tenant_id, profile_id, yard_id, owner_name, vehicle_plate, vehicle_model, vehicle_color, origin_authority, vehicle_unidentified, unidentified_reason, status)
      VALUES (${tenantId}::uuid, ${profile.id}::uuid, ${yard.id}::uuid, 'Pessoa proprietaria', 'ABC1D23', 'Modelo sintetico', 'Prata', 'Autoridade', true, 'Aguardando vistoria', 'ACTIVE_CUSTODY') RETURNING id
    `;
    const [connection] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO payment_connections (tenant_id, provider, scope, methods)
      VALUES (${tenantId}::uuid, 'stripe', 'organization', ARRAY['pix']) RETURNING id
    `;
    await tx.$executeRaw`
      INSERT INTO provider_connections (id, tenant_id, kind, provider, environment, label, status, created_by)
      VALUES (${connection.id}::uuid, ${tenantId}::uuid, 'payment', 'stripe', 'sandbox', 'Stripe teste', 'active', gen_random_uuid())
    `;
    const [intent] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_payment_intents (tenant_id, process_id, amount, methods, payer_name, payer_document,
        provider, payment_connection_id, expires_at, settled_charge_ids, created_by, created_at)
      VALUES (${tenantId}::uuid, ${process.id}::uuid, 10, ARRAY['pix'], 'Pagador', '00000000000',
        'stripe', ${connection.id}::uuid, ${registeredAt}, ARRAY[]::uuid[], ${actor.id}::uuid, ${paidAt}) RETURNING id
    `;
    await tx.$executeRaw`
      INSERT INTO impound_payment_refs (intent_id, tenant_id, provider, payment_connection_id, external_charge_id)
      VALUES (${intent.id}::uuid, ${tenantId}::uuid, 'stripe', ${connection.id}::uuid, ${resourceId})
    `;
    await tx.$executeRaw`
      INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency)
      VALUES (${tenantId}::uuid, ${process.id}::uuid, 'ADDITIONAL', 1, ${chargeAmount}, ${chargeAmount}, 'BRL')
    `;
    await tx.$executeRaw`
      INSERT INTO billing_provider_configs (provider, kind) VALUES ('stripe', 'payment')
      ON CONFLICT (provider) DO NOTHING
    `;
    const [tariff] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO billing_provider_tariffs (provider, currency, payment_method, card_region, installment_count,
        fixed_fee_cents, percentage_rate_micros, calculation_rule, effective_from)
      VALUES ('stripe', 'BRL', 'pix', 'not_applicable', 0, 100, 0, 'gross_up_minimum_net_v1', clock_timestamp()) RETURNING id
    `;
    const ledgerReference = "pcl_" + mark;
    await tx.$executeRaw`
      INSERT INTO impound_payment_ledgers (tenant_id, yard_id, intent_id, operation, provider, external_reference,
        service_due_cents, platform_margin_rate_micros, platform_margin_cents, provider_fee_cents, amount_cents,
        tariff_id, tariff_effective_from, tariff_payment_method, tariff_card_region, tariff_installment_count,
        tariff_fixed_fee_cents, tariff_percentage_rate_micros, tariff_calculation_rule, charge_business_at,
        request_fingerprint, created_by)
      VALUES (${tenantId}::uuid, ${yard.id}::uuid, ${intent.id}::uuid, 'charge:pix', 'stripe', ${ledgerReference},
        1000, 0, 0, 100, 1100, ${tariff.id}::uuid, ${paidAt}, 'pix', 'not_applicable', 0, 100, 0,
        'gross_up_minimum_net_v1', ${paidAt}, repeat('a', 64), ${actor.id}::uuid)
    `;
    if (seedPayoutCharge) {
      const paymentAccountRef = "fixture-gestora";
      const recipient = await tx.payoutRecipient.create({ data: {
        tenant_id: tenantId, kind: "ORGANIZATION", display_name: "Gestora G2", effective_from: paidAt,
        created_by: actor.id, updated_by: actor.id, status: "ACTIVE",
        payment_account_ref: paymentAccountRef, account_confirmed_at: paidAt,
      } });
      const charge = await tx.payoutCharge.create({ data: {
        tenant_id: tenantId,
        yard_id: yard.id,
        process_id: process.id,
        intent_id: intent.id,
        rule_business_at: paidAt,
        service_due_amount: "10.00",
        platform_margin_amount: "0.00",
        gross_amount: "10.00",
        gateway_fee_amount: "0.00",
        tax_invoice_amount: "0.00",
        tax_municipal_amount: "0.00",
        distributable_base_amount: "10.00",
        yard_active: true,
      } });
      const part = { tenant_id: tenantId, charge_id: charge.id, process_id: process.id, intent_id: intent.id };
      await tx.payoutAllocation.create({ data: {
        ...part, kind: "RESIDUAL", recipient_id: recipient.id, amount: "0.00", payment_account_ref: paymentAccountRef,
      } });
      await tx.payoutHold.create({ data: { ...part, reason: "NO_RULE", amount: "10.00", remaining_amount: "10.00" } });
    }
    return { actor, account, branch, yard, process, connection, intent, ledgerReference };
  });
  const { process, connection, intent, ledgerReference } = fixtures;
  const runner = new PrismaSettlementUnitRunner(db);
  const chargeId = "ch_" + mark;
  const input: OnlinePaymentInput = {
    tenantId, intentId: intent.id, provider: "stripe", reference: "patio:" + intent.id, ledgerReference,
    providerIntentId: resourceId, chargeId, account: { scope: "organization", connectionId: connection.id },
    grossCents: 1100, method: "pix", registeredAt, captures: [{ providerFactKey: chargeId, grossCents: 1100, occurredAt: paidAt }],
  };
  const rows = () => withTenantRls(db, tenantId, async tx => ({
    entries: await tx.financialEntry.findMany({ where: { tenant_id: tenantId }, orderBy: { competencia: "asc" } }),
    titles: await tx.financialTitle.findMany({ where: { tenant_id: tenantId } }),
    acts: await tx.impoundManualSettlement.findMany({ where: { tenant_id: tenantId, process_id: process.id } }),
    receipts: await tx.impoundPaymentReceipt.findMany({ where: { tenant_id: tenantId, intent_id: intent.id } }),
    intent: await tx.impoundPaymentIntent.findFirst({ where: { tenant_id: tenantId, id: intent.id } }),
    ref: await tx.impoundPaymentRef.findFirst({ where: { tenant_id: tenantId, intent_id: intent.id } }),
    trails: await tx.auditLog.findMany({ where: { tenant_id: tenantId, entity_id: intent.id }, orderBy: { id: "asc" } }),
  }));
  return { tenantId, ...fixtures, runner, input, rows };
}

test("G2 DB · retorno de moeda divergente preserva recibos e posição financeira da baixa e do retido", async () => {
  for (const path of ["settled", "held"] as const) {
    const w = await fixture(path === "held" ? 11 : 10, true);
    const repo = new RlsPrismaImpoundPaymentRepository(db);
    const deps = {
      runner: w.runner,
      resolveReference: repo.resolveImpoundPaymentReference.bind(repo),
      findIntent: repo.findById.bind(repo),
      now: () => registeredAt,
    };
    const obligationKey = w.tenantId + ":origem:fixture";
    const notice = {
      tenantId: w.tenantId, intentId: w.intent.id, provider: "stripe", externalEventId: "evt_moeda",
      externalResourceId: w.input.providerIntentId, receivedAt: registeredAt, providerPaidAt: paidAt,
      paidCents: w.input.grossCents, chargeStatus: "paid",
      stripeCharge: {
        intentId: w.input.providerIntentId, chargeId: w.input.chargeId, method: "pix",
        ledgerReference: w.ledgerReference, adjustmentPending: false,
      },
    } as const;
    const snapshot = async () => ({
      ...await w.rows(),
      money: await withTenantRls(db, w.tenantId, tx => tx.impoundPaymentMoneyEvent.findMany({
        where: { tenant_id: w.tenantId },
      })),
    });
    const before = await snapshot();
    const settlement = (currency: "BRL" | "USD") => composePatioSettlement({
      ...deps,
      async projectConfirmedStripe05bFee() {},
      payoutAllocation: "provider_split" as const,
      async readPayoutConfirmation() {
        return {
          payment: {
            tenantId: w.tenantId, yardId: w.yard.id, obligationKey, channel: "NEW",
            paymentRef: w.input.chargeId, expectedCents: payoutGrossCents, accumulatedCents: w.input.grossCents,
            state: "PAID", confirmedAt: paidAt.toISOString(), evidenceRef: "fixture", currency,
            recipientCredits: [],
          },
          legacyChargePosition: undefined,
          legacyConfirmation: { async findBySource() { return undefined; } },
        };
      },
    });
    assert.equal(await settlement("USD").reconcileTrustedImpoundPayment(notice), "pending_reconciliation", path);
    assert.deepEqual(await snapshot(), before, path);

    assert.equal(await settlement("BRL").reconcileTrustedImpoundPayment(notice), "applied", path);
    const after = await snapshot();
    assert.equal(after.receipts.length, 1, path);
    assert.equal(after.money.length, 1, path);
    assert.equal(after.intent?.status, path === "held" ? "funds_held" : "settled", path);
  }
});

test("T-2 DB · recorte, rollback antes do commit e recuperação da projeção depois da confirmação", async () => {
  const w = await fixture();
  const foreign = await fixture();
  const otherYardProcess = await withTenantRls(db, w.tenantId, async tx => {
    const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id, name, address, branch_id)
      VALUES (${w.tenantId}::uuid, 'Pátio B', 'Rua', ${w.branch.id}::uuid) RETURNING id
    `;
    await tx.yard.updateMany({ where: { tenant_id: w.tenantId, id: w.yard.id }, data: { branch_id: w.branch.id } });
    const [process] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, yard_id, owner_name, vehicle_plate, vehicle_model, vehicle_color, origin_authority, vehicle_unidentified, unidentified_reason, status)
      SELECT tenant_id, profile_id, ${yard.id}::uuid, owner_name, vehicle_plate, vehicle_model, vehicle_color, origin_authority, vehicle_unidentified, unidentified_reason, status
      FROM impound_processes WHERE tenant_id = ${w.tenantId}::uuid AND id = ${w.process.id}::uuid RETURNING id
    `;
    const [intent] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_payment_intents (tenant_id, process_id, amount, methods, payer_name, payer_document,
        provider, payment_connection_id, expires_at, settled_charge_ids, created_by, created_at)
      SELECT tenant_id, ${process.id}::uuid, amount, methods, payer_name, payer_document,
        provider, payment_connection_id, expires_at, settled_charge_ids, created_by, created_at
      FROM impound_payment_intents WHERE tenant_id = ${w.tenantId}::uuid AND id = ${w.intent.id}::uuid RETURNING id
    `;
    await tx.$executeRaw`
      INSERT INTO impound_payment_refs (intent_id, tenant_id, provider, payment_connection_id, external_charge_id)
      VALUES (${intent.id}::uuid, ${w.tenantId}::uuid, 'stripe', ${w.connection.id}::uuid, ${"pi_" + randomUUID()})
    `;
    return process.id;
  });
  await withTenantRls(db, w.tenantId, tx => tx.$executeRaw`
    INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by)
    VALUES (${w.tenantId}::uuid, ${w.actor.id}::uuid, 'YARD', ${w.yard.id}::uuid, ${w.actor.id}::uuid, ${w.actor.id}::uuid)
  `);

  const event = {
    eventId: "evt_" + randomUUID(), kind: "payment_intent.succeeded", occurredAt: paidAt.toISOString(),
    externalReference: w.input.reference, chargeId: w.input.providerIntentId,
    providerIntentId: w.input.providerIntentId, providerChargeId: w.input.chargeId,
  };
  const charge = {
    status: "paid" as const, paidCents: 1100, paidAt: event.occurredAt, raw: {
      id: event.chargeId, externalReference: event.externalReference, providerIntentId: event.providerIntentId,
      providerChargeId: event.providerChargeId, method: "pix", ledgerReference: w.ledgerReference,
      adjustmentPending: false, feeMovementId: "txn_captura",
    },
    providerFeeCents: 100,
  };
  let lookups = 0;
  let proved = false;
  const port = {
    async listPatioEvents({ from, through }) {
      lookups++;
      assert.ok(from <= paidAt && paidAt <= through);
      return { events: [event] };
    },
    async observePatioPayment() {
      return proved ? { status: "confirmed" as const, event, charge } : { status: "pending" as const };
    },
    async getCharge() { return charge; },
  } satisfies Pick<PaymentProviderPort, "listPatioEvents" | "observePatioPayment" | "getCharge">;
  const events = new PrismaWebhookEventRepository(db);
  const repository = new RlsPrismaImpoundPaymentRepository(db);
  const statements = new InMemoryStatementRepository(() => registeredAt);
  const statementsService = new StatementService(statements, { resolve: async () => ({ kind: "skip", reason: "no_subscription" }) },
    { record: async () => {} });
  const resolveReference = repository.resolveImpoundPaymentReference.bind(repository);
  const reconcileDeps = {
    events, refs: new InMemoryStatementRefRepository(), ports: {}, patioPorts: { stripe: port },
    settlement: new StatementSettlementService(statements, statementsService), resolveImpoundPaymentReference: resolveReference,
  };
  let failBeforeCommit = true;
  let preCommitAttempts = 0;
  const runner: Pick<SettlementUnitRunner, "run"> = {
    run: (tenantId, work) => w.runner.run(tenantId, async unit => {
      let wrotePayment = false;
      const result = await work({
        ...unit,
        onlinePayments: new Proxy(unit.onlinePayments, {
          get(store, key, receiver) {
            if (key === "saveIntent") return async (...args: Parameters<typeof store.saveIntent>) => {
              await store.saveIntent(...args);
              wrotePayment = true;
            };
            const value = Reflect.get(store, key, receiver);
            return typeof value === "function" ? value.bind(store) : value;
          },
        }),
      });
      if (wrotePayment && failBeforeCommit) {
        preCommitAttempts++;
        throw new ImpoundPaymentError(503, "ONLINE_PAYMENT_UNAVAILABLE", "fixture_rollback", "Settlement is unavailable.");
      }
      return result;
    }),
  };
  let failProjection = true;
  let projections = 0;
  const settlementDeps = {
    runner, resolveReference, findIntent: repository.findById.bind(repository), now: () => registeredAt,
    payoutAllocation: "outside_provider" as const,
    async projectConfirmedStripe05bFee() {
      projections++;
      if (failProjection) throw new Error("projection unavailable");
    },
  };
  const service = await buildPrismaImpoundPaymentService(db, {
    requery: composePatioRequery({ ...reconcileDeps, ...settlementDeps, resolvePort: async () => port }),
  });
  const app = express();
  app.use(express.json());
  app.use("/api/v1", attachAuthenticatedActor(), createImpoundPaymentRouter(async () => service, async () => ({
    source: "persistent_rbac", roles: ["manager"],
    permissions: [M03_POWER_PERMISSIONS.requeryPayment, M03_SCREEN_PERMISSIONS.onlinePayment],
  })));
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const token = await signAccessToken({ tenant_id: w.tenantId, user_id: w.actor.id, email: "user@example.invalid", roles: ["manager"] });
    const call = async (id = w.process.id) => {
      const response = await fetch(base + "/api/v1/impound-processes/" + id + "/online-payment/requery", {
        method: "POST", headers: { authorization: "Bearer " + token },
      });
      return { status: response.status, body: await response.json() };
    };
    const before = await w.rows();
    const beforeForeign = await foreign.rows();
    const notFound = await call(randomUUID());
    assert.equal(notFound.status, 404);
    assert.deepEqual(await call(otherYardProcess), notFound);
    assert.deepEqual(await call(foreign.process.id), notFound);
    assert.equal(lookups, 0);
    assert.deepEqual(await foreign.rows(), beforeForeign);

    assert.deepEqual(await call(), { status: 200, body: { data: { status: "pending_reconciliation" } } });
    assert.deepEqual(await w.rows(), before);
    assert.equal(await events.find("stripe", event.eventId), undefined);

    proved = true;
    const failed = await call();
    assert.equal(failed.status, 503);
    assert.equal(failed.body.error.reason, "fixture_rollback");
    assert.equal(preCommitAttempts, 1);
    assert.equal(projections, 0);
    assert.deepEqual(await w.rows(), before);
    const recoveryReceipt = await events.find("stripe", event.eventId);
    assert.equal(recoveryReceipt?.status, "received");

    failBeforeCommit = false;
    assert.deepEqual(await call(), { status: 200, body: { data: { status: "confirmed" } } });
    assert.equal(projections, 1);
    const written = await w.rows();
    assert.equal(written.acts.length, 1);
    assert.equal(written.entries.length, 1);
    assert.equal(written.titles.length, 1);
    assert.equal(written.receipts.length, 1);
    assert.equal(written.receipts[0]?.provider_paid_at.toISOString(), paidAt.toISOString());
    assert.equal(written.intent?.status, "settled");
    assert.equal((await events.find("stripe", event.eventId))?.status, "received");

    failProjection = false;
    const workerDeps = { ...reconcileDeps, impoundPayments: composePatioSettlement(settlementDeps) };
    const job = { provider: "stripe", externalEventId: event.eventId };
    assert.equal(await reconcileWebhookEvent(workerDeps, job), "settled");
    assert.equal(projections, 2);
    assert.equal(await reconcileWebhookEvent(workerDeps, job), "no_op");
    assert.deepEqual(await w.rows(), written);
    const receipt = await events.find("stripe", event.eventId);
    assert.equal(receipt?.id, recoveryReceipt?.id);
    assert.equal(receipt?.status, "processed");
    assert.equal(receipt?.provenance, "stripe_api");
  } finally {
    server.close();
    await once(server, "close");
  }
});

for (const alreadyPaidOnLegacy of [false, true]) test("T-06 F1 DB · webhook assinado e replay inerte" + (alreadyPaidOnLegacy ? " · antiga PRIMARY" : " · Stripe PRIMARY"), async () => {
  const w = await fixture(10, true);
  const repo = new RlsPrismaImpoundPaymentRepository(db);
  const resolveReference = repo.resolveImpoundPaymentReference.bind(repo);
  const events = new PrismaWebhookEventRepository(db);
  const obligationKey = w.tenantId + ":origem:fixture";
  if (alreadyPaidOnLegacy) {
    await withTenantRls(db, w.tenantId, tx => tx.payoutObligationReceipt.create({
      data: {
        tenant_id: w.tenantId, yard_id: w.yard.id, process_id: w.process.id, obligation_key: obligationKey,
        channel: "LEGACY", payment_ref: "legacy-fixture", kind: "PRIMARY", payout: "LEGACY_RECONCILIATION",
        expected_cents: 1000n, accumulated_cents: 1000n, currency: "BRL",
        confirmed_at: paidAt.toISOString(), evidence_ref: "legacy-statement-fixture", recipient_credits: [],
      },
    }));
  }
  const impoundPayments = composePatioSettlement({
    runner: w.runner, resolveReference, findIntent: repo.findById.bind(repo), now: () => registeredAt,
    payoutAllocation: "provider_split" as const,
    async projectConfirmedStripe05bFee() {},
    async readPayoutConfirmation(notice) {
      return {
        payment: {
          tenantId: w.tenantId, yardId: w.yard.id, obligationKey, channel: "NEW", paymentRef: w.input.chargeId,
          expectedCents: payoutGrossCents, accumulatedCents: w.input.grossCents, state: "PAID", confirmedAt: paidAt.toISOString(),
          evidenceRef: notice.externalEventId, currency: "BRL", recipientCredits: [],
        },
        legacyChargePosition: undefined,
        legacyConfirmation: { async findBySource() { return undefined; } },
      };
    },
  });
  const receipts = () => withTenantRls(db, w.tenantId, tx => tx.payoutObligationReceipt.findMany({
    where: { tenant_id: w.tenantId, process_id: w.process.id },
    orderBy: { id: "asc" },
  }));
  const cases = () => withTenantRls(db, w.tenantId, tx => tx.duplicatePaymentRefundCase.findMany({
    where: { tenant_id: w.tenantId },
  }));
  const before = await w.rows();
  const beforeReceipts = await receipts();
  await withSignedF1Webhook({ events, resolveImpoundPaymentReference: resolveReference, impoundPayments }, {
    reference: w.input.reference, resourceId: w.input.providerIntentId, chargeId: w.input.chargeId,
    ledgerReference: w.ledgerReference, paidAt, receivedAt: registeredAt,
  }, async ({ eventId, post, drain }) => {
    assert.equal(await post(false), 401);
    assert.equal(await events.find("stripe", eventId), undefined);
    assert.deepEqual(await w.rows(), before);
    assert.deepEqual(await receipts(), beforeReceipts);

    assert.equal(await post(true), 200);
    assert.equal((await events.find("stripe", eventId))?.signatureOk, true);
    assert.equal(await drain(), "settled");
    const applied = await w.rows();
    assert.equal(applied.acts.length, alreadyPaidOnLegacy ? 0 : 1);
    assert.equal(applied.receipts.length, 1);
    assert.equal(applied.intent?.status, alreadyPaidOnLegacy ? "funds_held" : "settled");
    const paid = await receipts();
    assert.equal(paid.length, beforeReceipts.length + 1);
    const stripeReceipt = paid.find(receipt => receipt.channel === "NEW");
    const refundCases = await cases();
    assert.deepEqual(refundCases.map(({ receipt_id, status }) => ({ receipt_id, status })),
      alreadyPaidOnLegacy ? [{ receipt_id: stripeReceipt?.id, status: "OPEN" }] : []);
    assert.equal(stripeReceipt?.kind, alreadyPaidOnLegacy ? "DUPLICATE_HELD" : "PRIMARY");
    assert.equal(stripeReceipt?.payout, alreadyPaidOnLegacy ? "NO_NEW_PAYOUT" : "HELD");
    assert.equal(stripeReceipt?.expected_cents, 1100n);
    assert.equal(stripeReceipt?.accumulated_cents, 1100n);

    assert.equal(await post(true), 200);
    assert.deepEqual(await w.rows(), applied);
    assert.deepEqual(await receipts(), paid);
    assert.deepEqual(await cases(), refundCases);
  });
});
