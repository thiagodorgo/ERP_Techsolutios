import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaSettlementUnitRunner } from "../src/modules/charging/charge-prisma.repository.js";
import { applyOnlinePayment, type OnlinePaymentInput } from "../src/modules/impound-payments/impound-payment.online-apply.js";

import type { TrustedImpoundPayment } from "../src/modules/impound-payments/impound-payment.types.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const paidAt = new Date("2027-02-01T01:40:00.000Z");
const registeredAt = new Date("2027-02-02T12:00:00.000Z");
const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "DATABASE_URL é obrigatória para a suíte PostgreSQL.");
const db = createPrismaClient(databaseUrl);
test.after(() => db.$disconnect());

async function fixture() {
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
        1000, 0, 0, 100, 1100, ${tariff.id}::uuid, ${paidAt}, 'pix', 'not_applicable', 0, 100, 0,
        'gross_up_minimum_net_v1', ${paidAt}, repeat('a', 64), ${actor.id}::uuid)
    `;
    return { actor, account, yard, process, connection, intent, ledgerReference };
  });
  const { account, process, connection, intent, ledgerReference } = fixtures;
  const runner = new PrismaSettlementUnitRunner(db);
  const chargeId = "ch_" + mark;
  const input: OnlinePaymentInput = {
    tenantId, intentId: intent.id, provider: "stripe", reference: "patio:" + intent.id, ledgerReference,
    providerIntentId: "pi_" + mark, chargeId, account: { scope: "organization", connectionId: connection.id },
    grossCents: 1100, method: "pix", registeredAt, captures: [{ providerFactKey: chargeId, grossCents: 1100, occurredAt: paidAt }],
  };

  return { tenantId, process, account, input, runner };
}

test("T-4/T-5 DB: devolução repetida preserva ingresso, contrapartida, vínculo único e dívida reaberta", async () => {
  const { tenantId, runner, input, process, account } = await fixture();
  const first = await applyOnlinePayment(runner, input);
  assert.ok(first.outcome === "applied" && first.kind === "settled");
  const adjustment = {
    tenantId, intentId: input.intentId, provider: input.provider, externalResourceId: input.providerIntentId,
    externalEventId: "evt_fev", receivedAt: registeredAt, providerPaidAt: paidAt, paidCents: input.grossCents, refundedCents: 100,
    refunds: [{ refundId: "re_fev", movementId: "txn_fev", amountCents: 100, refundedAt: "2027-02-03T18:00:00Z" }],
  };
  const apply = (externalEventId: string) => applyOnlinePayment(runner, {
    ...input, adjustment: { ...adjustment, externalEventId },
  });
  const rows = () => withTenantRls(db, tenantId, async tx => ({
    entries: await tx.financialEntry.findMany({ where: { tenant_id: tenantId }, orderBy: { competencia: "asc" } }),
    events: await tx.impoundPaymentMoneyEvent.findMany({ where: { tenant_id: tenantId, receipt_id: first.receiptId }, orderBy: { occurred_at: "asc" } }),
    links: await tx.impoundPaymentMoneyLink.findMany({ where: { tenant_id: tenantId, receipt_id: first.receiptId } }),
    acts: await tx.impoundManualSettlement.findMany({
      where: { tenant_id: tenantId, receipt_id: first.receiptId },
      include: { online_unlinks: { where: { tenant_id: tenantId } }, online_allocations: { where: { tenant_id: tenantId } } },
    }),
    charges: await tx.processCharge.findMany({ where: { tenant_id: tenantId, process_id: process.id } }),
    title: await tx.financialTitle.findFirstOrThrow({ where: { tenant_id: tenantId, id: first.receipt.titleId } }),
  }));
  const initial = await rows();
  assert.equal((await apply("evt_fev")).outcome, "applied");
  const after = await rows();
  assert.deepEqual(await apply("evt_replay"), { outcome: "applied", kind: "replay", receiptId: first.receiptId });
  assert.deepEqual(await rows(), after);
  assert.equal(after.entries.length, 2);
  assert.deepEqual(after.entries[0], initial.entries[0]);
  assert.deepEqual(after.entries.map(row => [row.account_id, row.direction, Number(row.amount), row.competencia]),
    [[account.id, "in", 10, "2027-01"], [account.id, "out", 1, "2027-02"]]);
  assert.equal(after.entries[1].reversal_of, null);
  assert.equal(after.events.length, 2);
  const [ingress, refund] = after.events;
  assert.equal(refund.provider_fact_key, "re_fev");
  assert.equal(refund.entry_id, after.entries[1].id);
  assert.equal(refund.posting_date?.toISOString().slice(0, 10), "2027-02-03");
  assert.equal(after.links.length, 1);
  assert.equal(after.links[0].ingress_event_id, ingress.id);
  assert.equal(after.links[0].out_event_id, refund.id);
  assert.equal(after.links[0].service_cents, 100n);
  assert.equal(after.acts.length, 1);
  assert.equal(after.acts[0].online_unlinks.length, 1);
  assert.equal(after.acts[0].online_unlinks[0].trigger_money_event_id, refund.id);
  assert.deepEqual(after.acts[0].online_allocations, initial.acts[0].online_allocations);
  assert.equal(after.acts.filter(row => !row.online_unlinks.length).length, 0);
  assert.equal(after.title.status, "cancelled");
  assert.equal(after.charges[0].settled_at, null);
  const read = await runner.run(tenantId, unit => unit.onlinePayments.read(input, false));
  assert.equal(read?.intent.heldCents, 900);
  assert.equal(read?.receipts[0].refundedGrossCents, 100);
});

test("T-5 DB: conciliação bloqueia a saída, mantém a observação e permite retomar o mesmo re_", async () => {
  const { tenantId, input, runner } = await fixture();
  const paid = await applyOnlinePayment(runner, input);
  assert.ok(paid.outcome === "applied" && paid.kind === "settled");
  const original = await runner.findSettlementById(tenantId, paid.receipt.settlementId);
  assert.ok(original);
  const reconcile = (reconciled: boolean) => withTenantRls(db, tenantId, tx => tx.financialEntry.updateMany({
    where: { tenant_id: tenantId, id: original.entryId },
    data: { reconciled, reconciled_at: reconciled ? registeredAt : null },
  }));
  const adjustment = {
    tenantId, intentId: input.intentId, provider: input.provider, externalResourceId: input.providerIntentId,
    externalEventId: "evt_blocked", receivedAt: registeredAt, providerPaidAt: paidAt, paidCents: input.grossCents, refundedCents: 150,
    refunds: [{ refundId: "re_fev", movementId: "txn_fev", amountCents: 150, refundedAt: "2027-02-12T18:00:00Z" }],
  };
  await reconcile(true);
  assert.equal((await applyOnlinePayment(runner, { ...input, adjustment })).outcome, "pending_reconciliation");
  const read = () => runner.run(tenantId, unit => unit.onlinePayments.read(input, false));
  const blocked = (await read())!;
  assert.equal(blocked.receipts[0].refundedObservedCents, 150);
  assert.equal(blocked.receipts[0].refundedGrossCents, 0);
  assert.equal(blocked.receipts[0].pendingCode, "settlement_title_changed");
  const pending = blocked.events.find(row => row.kind === "refund")!;
  assert.equal(pending.state, "observed");
  assert.equal((await runner.findSettlementById(tenantId, original.id))?.onlineUnlinked, undefined);
  await reconcile(false);
  assert.equal((await applyOnlinePayment(runner, { ...input, adjustment })).outcome, "applied");
  const resumed = (await read())!;
  assert.equal(resumed.receipts[0].pendingCode, null);
  assert.equal(resumed.receipts[0].refundedGrossCents, 150);
  assert.equal(resumed.events.find(row => row.id === pending.id)?.state, "posted");
  assert.equal((await runner.findSettlementById(tenantId, original.id))?.onlineUnlinked, true);
});

const dbDebit = { kind: "debit", movementId: "txn_debit", amountCents: 1000, occurredAt: "2027-02-15T15:00:00Z" } as const;
const dbCredit = { kind: "credit", movementId: "txn_credit", amountCents: 1000, occurredAt: "2027-03-09T14:30:00Z" } as const;
const dbOpen = { disputed: true, disputeId: "dp_main", disputedCents: 1000, disputedAt: dbDebit.occurredAt, disputeMovements: [dbDebit] };
const dbWon = { ...dbOpen, disputed: false, disputeResult: "won", disputeMovements: [dbDebit, dbCredit] } as const;

async function adjustmentFixture() {
  const w = await fixture();
  const apply = (facts: Partial<TrustedImpoundPayment>, externalEventId: string) => applyOnlinePayment(w.runner, {
    ...w.input,
    adjustment: {
      tenantId: w.tenantId, intentId: w.input.intentId, provider: w.input.provider,
      externalResourceId: w.input.providerIntentId, externalEventId, receivedAt: registeredAt,
      providerPaidAt: paidAt, paidCents: w.input.grossCents, ...facts,
    },
  });
  const read = () => w.runner.run(w.tenantId, unit => unit.onlinePayments.read(w.input, false));
  const cash = () => withTenantRls(db, w.tenantId, async tx => (await tx.financialEntry.findMany({
    where: { tenant_id: w.tenantId }, orderBy: { competencia: "asc" },
  })).map(row => [row.competencia, row.account_id, row.direction, Number(row.amount)]));
  return { ...w, apply, read, cash };
}

test("G1 CA-6 DB: vitória anterior à abertura lança débito e crédito em competências distintas", async () => {
  const w = await adjustmentFixture();
  const original = await applyOnlinePayment(w.runner, w.input);
  assert.ok(original.outcome === "applied" && original.kind === "settled");
  const outcome = await w.apply(dbWon, "evt_won_first");
  const after = (await w.read())!;
  assert.deepEqual({
    outcome: outcome.outcome, cash: await w.cash(), pending: after.receipts[0].pendingCode,
    result: after.receipts[0].disputeResult,
  }, {
    outcome: "applied", cash: [
      ["2027-01", w.account.id, "in", 10], ["2027-02", w.account.id, "out", 10], ["2027-03", w.account.id, "in", 10],
    ], pending: null, result: "won",
  });
  assert.equal((await w.runner.findSettlementById(w.tenantId, original.receipt.settlementId))?.onlineUnlink?.disputeId, dbOpen.disputeId);
  const debit = after.events.find(row => row.kind === "dispute_debit")!;
  assert.equal(after.events.find(row => row.kind === "dispute_credit")?.disputeDebitEventId, debit.id);
  assert.equal((await w.apply(dbOpen, "evt_open_late")).outcome, "applied");
  assert.deepEqual(await w.read(), after);
});

test("G2 CA-5/CA-6 DB: devolução de abril usa o crédito de março e deixa a dívida aberta", async () => {
  const w = await adjustmentFixture();
  const refund = { refundId: "re_april", movementId: "txn_april", amountCents: 100, refundedAt: "2027-04-06T17:00:00Z" };
  const facts = { ...dbWon, refunds: [refund], refundedCents: 100 };
  const outcome = await w.apply(facts, "evt_aggregate");
  const after = (await w.read())!;
  const event = after.events.find(row => row.providerFactKey === refund.refundId)!;
  assert.deepEqual({
    outcome: outcome.outcome, status: after.intent.status, held: after.intent.heldCents, applied: after.intent.appliedCents,
    refundService: event.serviceCents, cash: await w.cash(),
  }, {
    outcome: "applied", status: "funds_held", held: 900, applied: 0, refundService: 100, cash: [
      ["2027-01", w.account.id, "in", 10], ["2027-02", w.account.id, "out", 10],
      ["2027-03", w.account.id, "in", 10], ["2027-04", w.account.id, "out", 1],
    ],
  });
  const credit = after.events.find(row => row.kind === "dispute_credit")!;
  assert.deepEqual(await w.runner.run(w.tenantId, unit => unit.onlineMoney.readLinks(w.tenantId, event.id)),
    [{ moneyEventId: credit.id, serviceCents: 100 }]);
  const charges = await w.runner.run(w.tenantId, unit => unit.charges.listCharges({ tenantId: w.tenantId, processId: w.process.id }));
  assert.equal(charges.length, 1);
  assert.equal(charges[0].settledAt, undefined);
  assert.equal((await w.apply(facts, "evt_replay")).outcome, "applied");
  assert.deepEqual(await w.read(), after);
});
