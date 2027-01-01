import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { prisma as admin } from "../src/database/prisma.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaSettlementUnitRunner } from "../src/modules/charging/charge-prisma.repository.js";
import type { SettlementUnitRunner } from "../src/modules/charging/charge.types.js";
import { RlsPrismaImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment-prisma.repository.js";
import type { OnlinePaymentInput } from "../src/modules/impound-payments/impound-payment.online-apply.js";
import { composePatioSettlement, type ConfirmedStripePatioSettlement } from "../src/modules/subscription-billing/outbox/channel.runtime.js";
import type { PaymentProviderPort } from "../src/modules/subscription-billing/providers/payment/payment-provider.port.js";
import { InMemoryStatementRepository } from "../src/modules/subscription-billing/statements/statement.repository.js";
import { StatementService } from "../src/modules/subscription-billing/statements/statement.service.js";
import { StatementSettlementService } from "../src/modules/subscription-billing/statements/statement-settlement.service.js";
import { reconcileWebhookEvent } from "../src/modules/subscription-billing/webhooks/reconcile.service.js";
import { InMemoryStatementRefRepository } from "../src/modules/subscription-billing/webhooks/statement-refs.repository.js";
import { PrismaWebhookEventRepository } from "../src/modules/subscription-billing/webhooks/webhook-events.prisma.js";

import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

let db = admin;
let runtime: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;

test.before(async () => {
  const [role] = await admin.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
    SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
  `;
  if (role?.rolsuper || role?.rolbypassrls) {
    const url = process.env.DATABASE_URL;
    assert.ok(url, "DATABASE_URL é obrigatória para provisionar o papel de teste.");
    runtime = await createEphemeralRole(admin, url);
    db = runtime.client;
  }
});

const paidAt = new Date("2027-02-13T15:00:00Z");
const receivedAt = new Date("2027-03-14T15:00:00Z");
const registeredAt = new Date("2027-04-15T15:00:00Z");
test.after(async () => {
  try {
    await runtime?.drop();
  } finally {
    await admin.$disconnect();
  }
});

async function fixture(captureAt = paidAt) {
  const mark = randomUUID();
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
        provider, payment_connection_id, expires_at, settled_charge_ids, created_by)
      VALUES (${tenantId}::uuid, ${process.id}::uuid, 11, ARRAY['pix'], 'Pagador', '00000000000',
        'stripe', ${connection.id}::uuid, ${registeredAt}, ARRAY[]::uuid[], ${actor.id}::uuid) RETURNING id
    `;
    await tx.$executeRaw`
      INSERT INTO impound_payment_refs (intent_id, tenant_id, provider, payment_connection_id)
      VALUES (${intent.id}::uuid, ${tenantId}::uuid, 'stripe', ${connection.id}::uuid)
    `;
    await tx.$executeRaw`
      INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency)
      VALUES (${tenantId}::uuid, ${process.id}::uuid, 'ADDITIONAL', 1, 10, 10, 'BRL')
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
        1000, 0, 0, 100, 1100, ${tariff.id}::uuid, ${captureAt}, 'pix', 'not_applicable', 0, 100, 0,
        'gross_up_minimum_net_v1', ${captureAt}, repeat('a', 64), ${actor.id}::uuid)
    `;
    return { account, process, connection, intent, ledgerReference };
  });
  const { account, process, connection, intent, ledgerReference } = fixtures;
  const runner = new PrismaSettlementUnitRunner(db);
  const chargeId = "ch_" + mark;
  const input: OnlinePaymentInput = {
    tenantId, intentId: intent.id, provider: "stripe", reference: "patio:" + intent.id, ledgerReference,
    providerIntentId: "pi_" + mark, chargeId, account: { scope: "organization", connectionId: connection.id },
    grossCents: 1100, method: "pix", registeredAt, captures: [{ providerFactKey: chargeId, grossCents: 1100, occurredAt: captureAt }],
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
  return { tenantId, account, runner, input, rows };
}

function notices(
  w: Awaited<ReturnType<typeof fixture>>,
  runner: Pick<SettlementUnitRunner, "run"> = w.runner,
) {
  const events = new PrismaWebhookEventRepository(db);
  const impoundRepository = new RlsPrismaImpoundPaymentRepository(db);
  const resolveReference = impoundRepository.resolveImpoundPaymentReference.bind(impoundRepository);
  const projections: ConfirmedStripePatioSettlement[] = [];
  const impoundPayments = composePatioSettlement({
    runner, resolveReference, findIntent: impoundRepository.findById.bind(impoundRepository),
    now: () => registeredAt, payoutAllocation: "outside_provider", async projectConfirmedStripe05bFee(confirmed) { projections.push(confirmed); },
  });
  const capture = {
    at: w.input.captures[0].occurredAt, grossCents: 1100, previousCapturedCents: undefined as number | undefined,
  };
  let lookups = 0;
  const port: Pick<PaymentProviderPort, "getCharge"> = {
    async getCharge() {
      lookups++;
      return { status: "paid", paidAt: capture.at.toISOString(), paidCents: capture.grossCents, raw: {
        id: w.input.providerIntentId, externalReference: w.input.reference, providerIntentId: w.input.providerIntentId,
        providerChargeId: w.input.chargeId, method: "pix", ledgerReference: w.input.ledgerReference, adjustmentPending: false,
        previousCapturedCents: capture.previousCapturedCents,
      } };
    },
  };
  const statements = new InMemoryStatementRepository(() => registeredAt);
  const service = new StatementService(statements, { resolve: async () => ({ kind: "skip", reason: "no_subscription" }) },
    { record: async () => {} });
  const deps = {
    events, refs: new InMemoryStatementRefRepository(), ports: {}, patioPorts: { stripe: port as PaymentProviderPort },
    settlement: new StatementSettlementService(statements, service), impoundPayments,
    resolveImpoundPaymentReference: resolveReference, now: () => registeredAt,
  };
  return {
    capture, projections, lookups: () => lookups,
    async insert() {
      const externalEventId = "evt_" + randomUUID();
      await events.insertIfAbsent({
        provider: "stripe", externalEventId, bodyDigest: "a".repeat(64), signatureOk: true,
        externalReference: w.input.reference, externalResourceId: w.input.providerIntentId,
      }, receivedAt);
      return externalEventId;
    },
    run: (externalEventId: string) => reconcileWebhookEvent(deps, { provider: "stripe", externalEventId }),
    status: async (externalEventId: string) => (await events.find("stripe", externalEventId))?.status,
  };
}

test("aviso Stripe confirmado lança no pátio uma vez e revalida o mesmo ato e fatos no Prisma", async () => {
  const w = await fixture();
  const n = notices(w);
  const externalEventId = await n.insert();
  assert.equal(await n.run(externalEventId), "settled");
  assert.equal(await n.status(externalEventId), "processed");
  const written = await w.rows();
  assert.equal(written.entries.length, 1);
  assert.equal(written.entries[0]?.competencia, "2027-02");
  assert.equal(written.entries[0]?.account_id, w.account.id);
  assert.equal(written.entries[0]?.amount.toString(), "10");
  assert.equal(written.acts.length, 1);
  assert.equal(written.receipts[0]?.provider_paid_at.toISOString(), paidAt.toISOString());
  assert.equal(n.projections[0]?.settlementId, written.acts[0]?.id);
  assert.equal(n.projections[0]?.facts[0]?.factKey, w.input.chargeId);
  assert.equal(await n.run(externalEventId), "no_op");
  assert.equal(n.lookups(), 2);
  assert.equal(n.projections.length, 2);
  assert.deepEqual(n.projections[1], n.projections[0]);
  assert.deepEqual(await w.rows(), written);
});

test("avisos concorrentes quitam janeiro uma vez e o excedente fica em fevereiro", { timeout: 30_000 }, async () => {
  const january = new Date("2027-02-01T01:40:00Z");
  const february = new Date("2027-02-02T12:00:00Z");
  const w = await fixture(january);
  let arrivals = 0;
  let release!: () => void;
  const bothRead = new Promise<void>(resolve => { release = resolve; });
  const n = notices(w, {
    async run(tenantId, work) {
      const result = await w.runner.run(tenantId, work);
      // Both reconciliation calls have read the unpaid state before either can write.
      if (arrivals < 2) {
        if (++arrivals === 2) release();
        await bothRead;
      }
      return result;
    },
  });
  const first = await n.insert();
  const second = await n.insert();
  assert.deepEqual(await Promise.all([n.run(first), n.run(second)]), ["settled", "settled"]);
  assert.equal(arrivals, 2);
  assert.deepEqual(await Promise.all([n.status(first), n.status(second)]), ["processed", "processed"]);
  const januaryRows = await w.rows();
  assert.deepEqual(januaryRows.entries.map(row => [row.competencia, row.amount.toString()]), [["2027-01", "10"]]);
  assert.equal(januaryRows.acts.length, 1);
  assert.equal(januaryRows.acts[0].paid_at.toISOString(), january.toISOString());
  assert.equal(januaryRows.acts[0].posting_date?.toISOString().slice(0, 10), "2027-01-31");
  assert.deepEqual(januaryRows.titles.map(row => row.competencia), ["2027-01"]);
  assert.equal(januaryRows.receipts.length, 1);

  Object.assign(n.capture, { at: february, grossCents: 1150, previousCapturedCents: 1100 });
  const excess = await n.insert();
  assert.equal(await n.run(excess), "settled");
  const written = await w.rows();
  assert.deepEqual(written.acts, januaryRows.acts);
  assert.deepEqual(written.titles, januaryRows.titles);
  assert.deepEqual(written.entries.map(row => [row.account_id, row.competencia, row.amount.toString()]), [
    [w.account.id, "2027-01", "10"], [w.account.id, "2027-02", "0.5"],
  ]);
  assert.equal(written.receipts.length, 1);
  assert.equal(written.receipts[0].held_service_cents, 50n);
  assert.equal(await n.run(excess), "no_op");
  assert.equal(await n.run(first), "no_op");
  assert.deepEqual(await w.rows(), written);
});

test("J9 (db): o segundo aviso espera o primeiro e o reprocesso retém só o excedente", async () => {
  const [role] = await db.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
    SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
  `;
  assert.deepEqual(role, { rolsuper: false, rolbypassrls: false });
  const january = new Date("2027-02-01T01:40:00Z");
  const february = new Date("2027-02-02T12:00:00Z");
  const w = await fixture(january);
  const n = notices(w);
  const second = await n.insert();
  const first = await n.insert();
  Object.assign(n.capture, { at: february, grossCents: 1150, previousCapturedCents: 1100 });
  const before = await w.rows();
  assert.equal(await n.run(second), "pending_reconciliation");
  assert.equal(await n.status(second), "received");
  assert.deepEqual(await w.rows(), before);

  Object.assign(n.capture, { at: january, grossCents: 1100, previousCapturedCents: undefined });
  assert.equal(await n.run(first), "settled");
  assert.equal(await n.status(first), "processed");
  const januaryRows = await w.rows();
  assert.deepEqual(januaryRows.acts.map(act => act.paid_at), [january]);
  assert.deepEqual(januaryRows.entries.map(row => [row.competencia, row.amount.toString()]), [["2027-01", "10"]]);

  Object.assign(n.capture, { at: february, grossCents: 1150, previousCapturedCents: 1100 });
  assert.equal(await n.run(second), "settled");
  assert.equal(await n.status(second), "processed");
  const written = await w.rows();
  assert.deepEqual(written.acts, januaryRows.acts);
  assert.deepEqual(written.titles, januaryRows.titles);
  assert.deepEqual(written.entries.map(row => [row.competencia, row.amount.toString()]), [
    ["2027-01", "10"], ["2027-02", "0.5"],
  ]);
  assert.equal(written.receipts.length, 1);
  assert.equal(written.receipts[0]?.held_service_cents, 50n);
  assert.equal(await n.run(first), "no_op");
  assert.equal(await n.run(second), "no_op");
  assert.deepEqual(await w.rows(), written);
});
