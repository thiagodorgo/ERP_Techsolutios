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
import { createVehicleConnectInbox, createVehicleNoticeReprocessor } from "../src/modules/impound-payments/vehicle-connect-notice.prisma.js";
import { acceptVehicleConnectNotice, processVehicleConnectNotice } from "../src/modules/impound-payments/vehicle-connect-notice.service.js";
import type { VehicleNoticeObservation } from "../src/modules/impound-payments/vehicle-connect-notice.service.js";
import { createVehicleMarginReportRepository } from "../src/modules/impound-payments/vehicle-margin-report.prisma.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const paidAt = new Date("2027-02-01T01:40:00.000Z");
const registeredAt = new Date("2027-02-02T12:00:00.000Z");
const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "DATABASE_URL é obrigatória para a suíte PostgreSQL.");
const db = createPrismaClient(databaseUrl);
test.after(() => db.$disconnect());

async function fixture(direct = false) {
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
    if (!direct) await tx.$executeRaw`
      INSERT INTO impound_payment_ledgers (tenant_id, yard_id, intent_id, operation, provider, external_reference,
        service_due_cents, platform_margin_rate_micros, platform_margin_cents, provider_fee_cents, amount_cents,
        tariff_id, tariff_effective_from, tariff_payment_method, tariff_card_region, tariff_installment_count,
        tariff_fixed_fee_cents, tariff_percentage_rate_micros, tariff_calculation_rule, charge_business_at,
        request_fingerprint, created_by)
      VALUES (${tenantId}::uuid, ${yard.id}::uuid, ${intent.id}::uuid, 'charge:pix', 'stripe', ${ledgerReference},
        1000, 0, 0, 100, 1100, ${tariff.id}::uuid, ${paidAt}, 'pix', 'not_applicable', 0, 100, 0,
        'gross_up_minimum_net_v1', ${paidAt}, repeat('a', 64), ${actor.id}::uuid)
    `;
    const attemptId = randomUUID();
    const providerAccount = "acct_" + mark.replaceAll("-", "");
    if (direct) {
      const createdAt = new Date("2027-01-31T00:00:00Z");
      const rate = await tx.platformPayoutShareRate.create({ data: {
        tenant_id: tenantId, version: 1, rate_percent: 2.5, status: "ACTIVE", effective_from: createdAt,
        contract_approved_at: createdAt, contract_approved_by: actor.id, created_by: actor.id, updated_by: actor.id,
        reason: "Prova de cobrança direta",
      } });
      await tx.$executeRaw`
        INSERT INTO vehicle_connect_accounts (tenant_id, environment, account_id)
        VALUES (${tenantId}::uuid, 'test', ${providerAccount})
      `;
      await tx.$executeRaw`
        INSERT INTO vehicle_connect_binding_versions (tenant_id, environment, version, account_id, status, credential_version)
        VALUES (${tenantId}::uuid, 'test', 1, ${providerAccount}, 'confirmed', 'fixture')
      `;
      await tx.$executeRaw`
        INSERT INTO vehicle_direct_charge_attempts (
          id, tenant_id, environment, intent_id, yard_id, version, binding_version, rate_id, rate_version,
          rate_percent, method, issued_at, expires_at, quote_id, service_cents, margin_cents, fee_cents, amount_cents
        ) VALUES (
          ${attemptId}::uuid, ${tenantId}::uuid, 'test', ${intent.id}::uuid, ${yard.id}::uuid, 1, 1, ${rate.id}::uuid, 1,
          2.5, 'pix', ${createdAt}, ${registeredAt}, 'fixture', 1000, 25, 100, 1125
        )
      `;
      await tx.$executeRaw`
        INSERT INTO vehicle_direct_charge_outbox (tenant_id, attempt_id, state, provider_intent_id)
        VALUES (${tenantId}::uuid, ${attemptId}::uuid, 'sent', ${"pi_" + mark})
      `;
    }
    return { actor, account, yard, process, connection, intent, ledgerReference, attemptId, providerAccount };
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
  return { tenantId, actor, account, process, runner, store, periods, periodActor, input, rows, setAccountActive, directAttempt: { id: fixtures.attemptId, environment: "test", accountId: fixtures.providerAccount } as const };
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

for (const field of ["owner_name", "vehicle_plate", "vehicle_model", "vehicle_color"] as const) {
  test(`M03-07 CA-RECIBO-db: sem ${field} não há recibo nem título quitado`, async () => {
    const w = await fixture();
    await withTenantRls(db, w.tenantId, tx => tx.impoundProcess.updateMany({
      where: { tenant_id: w.tenantId, id: w.process.id }, data: { [field]: " " },
    }));
    const result = await applyOnlinePayment(w.runner, w.input);
    assert.ok(result.outcome === "applied" && result.kind === "held", JSON.stringify(result));
    const state = await w.rows();
    assert.equal(state.acts.length, 0);
    assert.equal(state.titles.length, 0);
    assert.equal(state.intent?.status, "funds_held");
    assert.equal(state.intent?.held_reason, "settlement_blocked");
    assert.equal(state.entries.length, 1, "preserva o ingresso já recebido");
    const charges = await withTenantRls(db, w.tenantId, tx => tx.processCharge.findMany({
      where: { tenant_id: w.tenantId, process_id: w.process.id },
    }));
    assert.ok(charges.length > 0);
    assert.ok(charges.every(row => row.settled_at === null));
    await applyOnlinePayment(w.runner, w.input);
    const replay = await w.rows();
    assert.deepEqual(replay.acts, state.acts);
    assert.deepEqual(replay.titles, state.titles);
    assert.deepEqual(replay.entries, state.entries);
  });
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
  assert.equal(first.receipt.ownerName, "Pessoa proprietaria");
  assert.deepEqual([first.receipt.vehicle.plate, first.receipt.vehicle.model, first.receipt.vehicle.color],
    ["ABC1D23", "Modelo sintetico", "Prata"]);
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

test("T-9-db · aviso de fee antes e depois da captura confirmada lança um ato e uma margem", async () => {
  for (const feeFirst of [true, false]) {
    const w = await fixture(true);
    const scope = { tenantId: w.tenantId, environment: "test", accountId: w.directAttempt.accountId } as const;
    const inbox = createVehicleConnectInbox(db, async () => [w.tenantId]);
    const worker = createVehicleNoticeReprocessor(db, w.runner, () => registeredAt);
    const charge = {
      ...scope, attemptId: w.directAttempt.id, intentId: w.input.providerIntentId,
      chargeId: w.input.chargeId.replaceAll("-", ""), currency: "brl", amountCents: 1125, paidAt,
    };
    const fee = {
      ...scope, chargeId: charge.chargeId, feeId: "fee_Exemplo", currency: "brl",
      amountCents: 25, refundedCents: 0, balanceTransactionId: "txn_Exemplo", balanceStatus: "available",
    } as const;
    const notices = ["application_fee.created", "payment_intent.succeeded"];
    if (!feeFirst) notices.reverse();
    for (const [position, kind] of notices.entries()) {
      const eventId = "evt_" + kind;
      const notice = { ...scope, id: eventId, objectId: charge.intentId, destination: "connected", kind } as const;
      assert.equal(await acceptVehicleConnectNotice(inbox, async () => notice, { environment: "test", kind: "connected" },
        new Uint8Array(), "fixture"), "accepted");
      if (position === 0) {
        const refusing = createVehicleNoticeReprocessor(db, {
          run: (tenantId, work) => w.runner.run(tenantId, async unit => {
            const result = await work(unit);
            if (result && typeof result === "object" && "outcome" in result && result.outcome === "applied") {
              throw new Error("falha após lançamento da margem");
            }
            return result;
          }),
        }, () => registeredAt);
        await assert.rejects(processVehicleConnectNotice(refusing, async () => ({ kind: "captured", charge, fee }), scope, eventId),
          { message: "falha após lançamento da margem" });
        assert.equal((await w.rows()).receipts.length, 0);
        await withTenantRls(db, w.tenantId, async tx => {
          assert.deepEqual(await tx.$queryRaw`
            SELECT id FROM vehicle_margin_ledger_entries WHERE tenant_id = ${w.tenantId}::uuid
          `, []);
          assert.deepEqual(await tx.$queryRaw`
            SELECT state FROM vehicle_connect_notice_inbox WHERE tenant_id = ${w.tenantId}::uuid
          `, [{ state: "pending" }]);
        });
      }
      assert.equal(await processVehicleConnectNotice(worker, async () => ({
        kind: "captured", charge, fee: kind === "application_fee.created" ? fee : null,
      }), scope, eventId), kind === "application_fee.created" || feeFirst ? "processed" : "pending");
    }
    assert.equal((await w.rows()).acts.length, 1);
    const report = await createVehicleMarginReportRepository(db).read(w.tenantId);
    assert.equal(report.totalReceivedCents, 0);
    assert.deepEqual(report.directRows?.map(row => ({
      original: row.originalMarginCents, received: row.receivedMarginCents, state: row.state,
    })), [{ original: 25, received: 25, state: "received" }]);
    await withTenantRls(db, w.tenantId, async tx => {
      assert.deepEqual(await tx.$queryRaw`
        SELECT base_cents, margin_cents, fee_cents FROM vehicle_margin_ledger_entries
        WHERE tenant_id = ${w.tenantId}::uuid
      `, [{ base_cents: 1000n, margin_cents: 25n, fee_cents: 100n }]);
      assert.deepEqual(await tx.$queryRaw`
        SELECT observed_cents, available FROM vehicle_margin_fee_evidence WHERE tenant_id = ${w.tenantId}::uuid
      `, [{ observed_cents: 25n, available: true }]);
    });
  }
});

test("T-10-db · aviso guarda perda antecipada, abertura conclui e prova tardia completa uma única obrigação", async () => {
  for (const order of ["opening_first", "loss_first", "legacy_loss", "legacy_refund"] as const) {
    const legacy = order === "legacy_loss" || order === "legacy_refund";
    const w = await fixture(true);
    const scope = { tenantId: w.tenantId, environment: "test", accountId: w.directAttempt.accountId } as const;
    const inbox = createVehicleConnectInbox(db, async () => [w.tenantId]);
    const worker = createVehicleNoticeReprocessor(db, w.runner, () => registeredAt);
    const charge = { ...scope, attemptId: w.directAttempt.id, intentId: w.input.providerIntentId,
      chargeId: w.input.chargeId.replaceAll("-", ""), currency: "brl", amountCents: 1125, paidAt };
    const fee = { ...scope, chargeId: charge.chargeId, feeId: "fee_Disputa", currency: "brl", amountCents: 25,
      refundedCents: 0, balanceTransactionId: "txn_Fee", balanceStatus: "available" } as const;
    const disputeId = "dp_Exemplo";
    const movementId = "txn_Debito";
    const disputedAt = "2027-02-02T11:00:00.000Z";
    const loss = { kind: "dispute_lost", disputeId, movementId, returnedServiceCents: 1000, unrecoverableFeeCents: 12 } as const;
    type Adjustment = NonNullable<Extract<VehicleNoticeObservation, { kind: "captured" }>["adjustment"]>;
    const send = async (id: string, kind: string, pointer?: { lost: boolean; margin: Adjustment["margin"] }, refunded = 0,
      consumer = worker) => {
      const verified = { ...scope, id, objectId: charge.intentId, destination: "connected", kind } as const;
      assert.equal(await acceptVehicleConnectNotice(inbox, async () => verified, { environment: "test", kind: "connected" },
        new Uint8Array(), "fixture"), "accepted");
      return processVehicleConnectNotice(consumer, async () => ({
        kind: "captured", charge, fee: { ...fee, refundedCents: refunded },
        ...(pointer ? { adjustment: {
          facts: { tenantId: w.tenantId, intentId: w.input.intentId, provider: "stripe", externalEventId: id,
            externalResourceId: charge.intentId, receivedAt: registeredAt, paidCents: 1125, disputed: true,
            disputeId, disputedCents: 1125, disputedAt,
            stripeCharge: { intentId: charge.intentId, chargeId: charge.chargeId, adjustmentPending: false },
            ...(order === "legacy_refund" && pointer.lost ? {
              refundedCents: 1125,
              refunds: [{ refundId: "re_Debito", movementId, amountCents: 1125, refundedAt: disputedAt }],
            } : {}),
            ...(pointer.lost ? { disputeResult: "lost" as const,
              disputeMovements: [{ kind: "debit" as const, movementId, amountCents: 1125, occurredAt: disputedAt }] } : {}),
          }, margin: pointer.margin,
        } } : {}),
      }), scope, id);
    };
    const opened = { lost: false, margin: [{ kind: "dispute_open", disputeId }] } as const;
    const lost = { lost: true, margin: [loss] } as const;
    const ordered = () => withTenantRls(db, w.tenantId, tx => tx.$queryRaw`
      SELECT economic_id, amount_cents, dispatch_state, provider_returned_cents, return_evidence
      FROM vehicle_margin_return_requests WHERE tenant_id = ${w.tenantId}::uuid
    `);
    assert.equal(await send("evt_Captura", "payment_intent.succeeded"), "processed");
    if (order === "loss_first") {
      assert.equal(await send("evt_Perda", "charge.dispute.closed", lost), "pending");
      assert.deepEqual(await ordered(), []);
      assert.deepEqual(await withTenantRls(db, w.tenantId, tx => tx.$queryRaw`
        SELECT phase FROM vehicle_margin_dispute_events WHERE tenant_id = ${w.tenantId}::uuid
      `), [{ phase: "loss_pending" }]);
      assert.equal(await send("evt_Abertura", "charge.dispute.created", opened), "pending");
    } else if (legacy) {
      assert.equal(await send("evt_Perda", "charge.dispute.closed", { ...lost, margin: [] }), "processed");
      await withTenantRls(db, w.tenantId, async tx => {
        assert.deepEqual(await tx.$queryRaw`
          SELECT kind, service_cents FROM impound_payment_money_events
          WHERE tenant_id = ${w.tenantId}::uuid AND provider_movement_id = ${movementId} AND entry_id IS NOT NULL
        `, [{ kind: order === "legacy_refund" ? "refund" : "dispute_debit", service_cents: 1000n }]);
        const legacyAt = new Date(disputedAt);
        await tx.$executeRaw`
          INSERT INTO vehicle_margin_dispute_events (tenant_id, origin_entry_id, provider_dispute_id, phase,
            reserved_margin_cents, company_fee_cents, observed_at)
          SELECT tenant_id, id, ${disputeId}, 'lost', 0, ${loss.unrecoverableFeeCents}::bigint, ${legacyAt}
          FROM vehicle_margin_ledger_entries
          WHERE tenant_id = ${w.tenantId}::uuid AND adjustment_of_entry_id IS NULL
        `;
        await tx.$executeRaw`
          INSERT INTO vehicle_margin_ledger_entries (tenant_id, yard_id, canonical_payment_ref, installment, channel,
            paid_at, competence_month, base_cents, rate_id, rate_version, rate_percent, margin_cents, fee_cents, gross_cents,
            modality, evidence, adjustment_of_entry_id, adjustment_event_ref, payment_receipt_id)
          SELECT tenant_id, yard_id, canonical_payment_ref, installment, channel, ${legacyAt}, '2027-02-01',
            -base_cents, rate_id, rate_version, rate_percent, -margin_cents, 0, -base_cents - margin_cents,
            'direct_charge_reversal', '{"observedServiceCents":1000,"route":"provider"}', id, ${movementId}, payment_receipt_id
          FROM vehicle_margin_ledger_entries
          WHERE tenant_id = ${w.tenantId}::uuid AND adjustment_of_entry_id IS NULL
        `;
      });
    } else {
      assert.equal(await send("evt_Abertura", "charge.dispute.created", opened), "processed");
      const refusing = createVehicleNoticeReprocessor(db, {
        run: (tenantId, work) => w.runner.run(tenantId, async unit => {
          const result = await work(unit);
          if (result && typeof result === "object" && "outcome" in result && result.outcome === "applied") {
            throw new Error("falha após obrigação");
          }
          return result;
        }),
      }, () => registeredAt);
      await assert.rejects(send("evt_Perda", "charge.dispute.closed", lost, 0, refusing), { message: "falha após obrigação" });
      assert.deepEqual(await ordered(), []);
      assert.deepEqual(await withTenantRls(db, w.tenantId, tx => tx.$queryRaw`
        SELECT margin_cents FROM vehicle_margin_ledger_entries WHERE tenant_id = ${w.tenantId}::uuid
      `), [{ margin_cents: 25n }]);
      assert.equal(await send("evt_Perda", "charge.dispute.closed", lost), "pending");
    }
    if (legacy) {
      assert.deepEqual(await ordered(), []);
    } else {
      assert.deepEqual(await ordered(), [{ economic_id: movementId, amount_cents: 25n, dispatch_state: "awaiting_evidence",
        provider_returned_cents: null, return_evidence: null }]);
      assert.ok((await worker.listPending(scope, null)).some(event => event.id === "evt_Perda"));
    }
    const proven = { lost: true, margin: [{ ...loss, feeReturn: { evidence: "prova_Tardia", feeAlreadyReturnedCents: 25 } }] } as const;
    for (const id of [legacy ? "evt_Prova" : "evt_Perda", "evt_Repetida"]) {
      assert.equal(await send(id, "charge.dispute.closed", proven, 25), "processed");
    }
    assert.deepEqual(await ordered(), [{ economic_id: movementId, amount_cents: 25n, dispatch_state: "satisfied",
      provider_returned_cents: 25n, return_evidence: "prova_Tardia" }]);
    assert.deepEqual(await withTenantRls(db, w.tenantId, tx => tx.$queryRaw`
      SELECT base_cents, margin_cents, fee_cents, gross_cents FROM vehicle_margin_ledger_entries
      WHERE tenant_id = ${w.tenantId}::uuid ORDER BY base_cents DESC
    `), [{ base_cents: 1000n, margin_cents: 25n, fee_cents: 100n, gross_cents: 1125n },
      { base_cents: -1000n, margin_cents: -25n, fee_cents: 0n, gross_cents: -1025n }]);
  }
});
