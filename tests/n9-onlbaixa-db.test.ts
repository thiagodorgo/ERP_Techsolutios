import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { databaseErrorCodes } from "../src/database/transient-db-error.js";
import { PrismaSettlementUnitRunner } from "../src/modules/charging/charge-prisma.repository.js";
import type { SettlementUnitContext, SettlementUnitRunner } from "../src/modules/charging/charge.types.js";
import { PrismaFinancialPeriodCloseStore } from "../src/modules/financial-period-closes/financial-period-close-prisma.repository.js";
import { FinancialPeriodCloseService } from "../src/modules/financial-period-closes/financial-period-close.service.js";
import { applyOnlinePayment, type OnlinePaymentInput } from "../src/modules/impound-payments/impound-payment.online-apply.js";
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
      INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status)
      VALUES (${tenantId}::uuid, ${profile.id}::uuid, ${yard.id}::uuid, 'Autoridade', true, 'Aguardando vistoria', 'ACTIVE_CUSTODY') RETURNING id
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
  const { account, process, actor, connection, intent, ledgerReference } = fixtures;
  const runner = new PrismaSettlementUnitRunner(db);
  const store = new PrismaFinancialPeriodCloseStore(db);
  const periods = new FinancialPeriodCloseService(store);
  const periodActor = { tenantId, userId: actor.id, roles: ["tenant_admin" as const], permissions: [] };
  const chargeId = "ch_" + mark;
  const input: OnlinePaymentInput = {
    tenantId, intentId: intent.id, provider: "stripe", reference: "patio:" + intent.id, ledgerReference,
    providerIntentId: "pi_" + mark, chargeId, account: { scope: "organization", connectionId: connection.id },
    grossCents: 1100, method: "pix", registeredAt, captures: [{ providerFactKey: chargeId, grossCents: 1100, occurredAt: paidAt }],
  };
  const setAccountActive = (active: boolean) => withTenantRls(db, tenantId,
    tx => tx.financialAccount.updateMany({ where: { tenant_id: tenantId, id: account.id }, data: { is_active: active } }));
  const rows = () => withTenantRls(db, tenantId, async tx => ({
    entries: await tx.financialEntry.findMany({ where: { tenant_id: tenantId }, orderBy: { competencia: "asc" } }),
    titles: await tx.financialTitle.findMany({ where: { tenant_id: tenantId } }),
    acts: await tx.impoundManualSettlement.findMany({ where: { tenant_id: tenantId, process_id: process.id } }),
    receipts: await tx.impoundPaymentReceipt.findMany({ where: { tenant_id: tenantId, intent_id: intent.id } }),
    intent: await tx.impoundPaymentIntent.findFirst({ where: { tenant_id: tenantId, id: intent.id } }),
    ref: await tx.impoundPaymentRef.findFirst({ where: { tenant_id: tenantId, intent_id: intent.id } }),
    trails: await tx.auditLog.findMany({ where: { tenant_id: tenantId, entity_id: intent.id } }),
  }));
  return { tenantId, actor, account, process, runner, store, periods, periodActor, input, rows, setAccountActive };
}

function afterPreRead(runner: SettlementUnitRunner, change: () => Promise<void>) {
  let first = true;
  const wrapped: Pick<SettlementUnitRunner, "run"> = {
    async run(tenantId, work) {
      const result = await runner.run(tenantId, work);
      if (first) {
        first = false;
        await change();
      }
      return result;
    },
  };
  return wrapped;
}

test("T-2-db: janeiro intacto, trava da intenção, replay simultâneo e duplicado", async () => {
  const w = await fixture();
  const january = (await w.periods.close(w.periodActor, "2027-01", {})).record.snapshot;
  const simultaneous = await Promise.all(["evt_first", "evt_concurrent"].map(externalEventId => {
    const input = { ...w.input, externalEventId };
    return applyOnlinePayment(w.runner, input);
  }));
  const first = simultaneous.find(result => result.outcome === "applied" && result.kind === "settled");
  assert.ok(first?.outcome === "applied" && first.kind === "settled", JSON.stringify(simultaneous));
  assert.ok(simultaneous.some(result => result.outcome === "applied" && result.kind === "replay" && result.receiptId === first.receiptId));
  assert.equal(first.receipt.paidAt, paidAt.toISOString());
  assert.equal(first.receipt.postingDate, "2027-02-01");
  await w.runner.run(w.tenantId, async unit => {
    assert.ok(await unit.onlinePayments.read(w.input, true));
    await assert.rejects(withTenantRls(db, w.tenantId, tx => tx.$queryRaw`
      SELECT id FROM impound_payment_intents WHERE tenant_id = ${w.tenantId}::uuid AND id = ${w.input.intentId}::uuid FOR UPDATE NOWAIT
    `), error => databaseErrorCodes(error).includes("55P03"));
  });

  const feb = await w.periods.close(w.periodActor, "2027-02", {});
  assert.equal(feb.record.snapshot?.latest.material.entries.in.sumAmount, 10);
  const replay = await Promise.all(["evt_new", "evt_repeat"].map(externalEventId => {
    const input = { ...w.input, externalEventId };
    return applyOnlinePayment(w.runner, input);
  }));
  assert.deepEqual(replay, Array.from({ length: 2 }, () => ({ outcome: "applied", kind: "replay", receiptId: first.receiptId })));
  const secondCharge = "ch_" + randomUUID();
  const second = await applyOnlinePayment(w.runner, {
    ...w.input, chargeId: secondCharge, providerIntentId: "pi_" + randomUUID(),
    captures: [{ ...w.input.captures[0], providerFactKey: secondCharge }],
  });
  assert.ok(second.outcome === "applied" && second.kind === "held");
  const state = await w.rows();
  assert.equal(state.acts.length, 1);
  assert.equal(state.receipts.find(row => row.id === first.receiptId)?.next_act_n, 2);
  assert.equal(state.titles.length, 1);
  assert.deepEqual(state.entries.map(row => [row.account_id, row.competencia, Number(row.amount)]), [
    [w.account.id, "2027-02", 10], [w.account.id, "2027-03", 10],
  ]);
  assert.equal(state.receipts.find(row => row.external_charge_id === secondCharge)?.is_duplicate, true);
  assert.equal(state.intent?.external_charge_id, w.input.providerIntentId);
  assert.equal(state.ref?.external_charge_id, w.input.providerIntentId);
  assert.deepEqual(state.trails.map(row => row.action).sort(), ["impound_payment.applied", "impound_payment.held"]);
  assert.deepEqual((await w.store.find(w.tenantId, "2027-01"))?.snapshot, january);
  assert.deepEqual((await w.store.find(w.tenantId, "2027-02"))?.snapshot, feb.record.snapshot);
  const other = await fixture();
  assert.deepEqual(await applyOnlinePayment(other.runner, { ...w.input, tenantId: other.tenantId }), { outcome: "rejected" });
  assert.equal((await other.rows()).entries.length, 0);
});

for (const operation of ["close", "reopen"] as const) {
  test(`T-2-db: ${operation} entre a pré-leitura e a trava invalida o primeiro candidato`, async () => {
    const w = await fixture();
    await w.periods.close(w.periodActor, "2027-01", {});
    if (operation === "reopen") await w.periods.close(w.periodActor, "2027-02", {});
    const runner = afterPreRead(w.runner, async () => {
      if (operation === "reopen") await w.periods.reopen(w.periodActor, "2027-02", { reason: "Revisão de teste" });
      else await w.periods.close(w.periodActor, "2027-02", {});
    });
    const result = await applyOnlinePayment(runner, w.input);
    assert.ok(result.outcome === "applied" && result.kind === "settled", JSON.stringify(result));
    const expected = operation === "reopen" ? "2027-02-01" : "2027-03-01";
    assert.equal(result.receipt.postingDate, expected);
    assert.equal(result.receipt.paidAt, paidAt.toISOString());
    const state = await w.rows();
    assert.deepEqual(state.entries.map(entry => entry.competencia), [expected.slice(0, 7)]);
    assert.equal(state.acts.length, 1);
    assert.equal((await w.store.find(w.tenantId, "2027-02"))?.snapshot?.latest.material.entries.in.count, 0);
  });
}

test("BO43-db: ingresso observado muda entre pré-leitura e FOR UPDATE com os meses abertos", async () => {
  const w = await fixture();
  const changedAt = new Date("2027-02-02T12:00:00.000Z");
  const runner = afterPreRead(w.runner, async () => {
    await w.setAccountActive(false);
    const observed = await applyOnlinePayment(w.runner, {
      ...w.input, captures: [{ ...w.input.captures[0], occurredAt: changedAt }],
    });
    assert.equal(observed.outcome, "pending_reconciliation");
    assert.equal((await w.rows()).entries.length, 0);
    await w.setAccountActive(true);
  });
  const result = await applyOnlinePayment(runner, w.input);
  assert.ok(result.outcome === "applied" && result.kind === "settled", JSON.stringify(result));
  assert.equal(result.receipt.paidAt, changedAt.toISOString());
  assert.equal(result.receipt.postingDate, "2027-02-02");
  const state = await w.rows();
  assert.deepEqual(state.entries.map(entry => entry.competencia), ["2027-02"]);
  assert.equal(state.acts.length, 1);
  assert.equal(state.receipts.length, 1);
});

test("B6-db: falha ao gravar recibo reverte ingresso, título e fato, e permite reprocessar", async () => {
  const w = await fixture();
  const failure = new Error("Recibo indisponível");
  const broken: Pick<SettlementUnitRunner, "run"> = {
    run: (tenantId, work) => w.runner.run(tenantId, unit => {
      const settlements: SettlementUnitContext["settlements"] = {
        findByAction: (...args) => unit.settlements.findByAction(...args),
        findById: (...args) => unit.settlements.findById(...args),
        listByProcess: (...args) => unit.settlements.listByProcess(...args),
        async insert() { throw failure; },
      };
      return work({ ...unit, settlements });
    }),
  };
  await assert.rejects(applyOnlinePayment(broken, w.input), error => error === failure);
  const rolledBack = await w.rows();
  assert.deepEqual([rolledBack.receipts.length, rolledBack.entries.length, rolledBack.titles.length, rolledBack.trails.length], [0, 0, 0, 0]);
  assert.equal(rolledBack.intent?.status, "pending");
  const success = await applyOnlinePayment(w.runner, w.input);
  assert.ok(success.outcome === "applied" && success.kind === "settled");
  assert.equal(success.actNumber, 1);
});

test("B4-db: outro ch_ continua duplicado depois de o principal ser integralmente devolvido", async () => {
  const w = await fixture();
  const first = await applyOnlinePayment(w.runner, w.input);
  assert.ok(first.outcome === "applied" && first.kind === "settled");
  // Estado de entrada que a unidade de reversão entrega quando só resta o histórico do ato.
  await withTenantRls(db, w.tenantId, async tx => {
    await tx.impoundPaymentReceipt.updateMany({
      where: { tenant_id: w.tenantId, id: first.receiptId },
      data: { applied_service_cents: 0n, refunded_service_cents: 1000n, refunded_cents: 1100n, refunded_observed_cents: 1100n },
    });
    await tx.impoundPaymentIntent.updateMany({
      where: { tenant_id: w.tenantId, id: w.input.intentId },
      data: { status: "reversed", applied_amount: 0, refunded_amount: 10, reversed_at: registeredAt },
    });
  });
  const chargeId = "ch_" + randomUUID();
  const duplicate = await applyOnlinePayment(w.runner, {
    ...w.input, chargeId, providerIntentId: "pi_" + randomUUID(),
    captures: [{ ...w.input.captures[0], providerFactKey: chargeId }],
  });
  assert.ok(duplicate.outcome === "applied" && duplicate.kind === "held");
  const state = await w.rows();
  assert.equal(state.intent?.status, "funds_held");
  assert.equal(state.intent?.external_charge_id, w.input.providerIntentId);
  assert.equal(state.ref?.external_charge_id, w.input.providerIntentId);
  assert.equal(state.receipts.find(row => row.external_charge_id === chargeId)?.is_duplicate, true);
  assert.equal(state.acts.length, 1);
});

test("B6-db: calendário esgotado mantém a observação e a reabertura efetiva o mesmo fato", async () => {
  const w = await fixture();
  const month = "9999-12";
  const atLimit = new Date("9999-12-31T12:00:00.000Z");
  await w.periods.close(w.periodActor, month, {});
  const input = { ...w.input, captures: [{ ...w.input.captures[0], occurredAt: atLimit }] };
  const observed = await applyOnlinePayment(w.runner, input);
  assert.equal(observed.outcome, "pending_reconciliation");
  const before = await w.rows();
  assert.equal(before.entries.length, 0);
  assert.equal(before.receipts[0]?.pending_code, "no_open_day");
  await w.periods.reopen(w.periodActor, month, { reason: "Revisão de competência de teste" });
  const restored = await applyOnlinePayment(w.runner, input);
  assert.ok(restored.outcome === "applied" && restored.kind === "settled");
  assert.equal(restored.receiptId, before.receipts[0]?.id);
  assert.equal(restored.receipt.paidAt, atLimit.toISOString());
  assert.equal(restored.receipt.postingDate, "9999-12-31");
  const after = await w.rows();
  assert.deepEqual(after.entries.map(entry => [entry.competencia, Number(entry.amount)]), [[month, 10]]);
  assert.equal(after.acts.length, 1);
});
