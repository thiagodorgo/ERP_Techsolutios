import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { createPgAdapter, createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { recordConfirmedImpoundPayoutCredits } from "../src/modules/impound-payments/impound-payment.provider-event.js";
import type { TrustedImpoundPayment } from "../src/modules/impound-payments/impound-payment.types.js";
import { RlsPrismaPayoutReconciliationWriter } from "../src/modules/payouts/payout-reconciliation-prisma.repository.js";
import { PrismaPayoutSettlementRepository } from "../src/modules/payouts/payout-settlement-prisma.repository.js";
import { PrismaPayoutObligationRepository } from "../src/modules/payouts/payout-obligation-prisma.repository.js";
import { persistPayoutObligationReceipt } from "../src/modules/payouts/payout-settlement.service.js";
import type { LegacyObligationConfirmationPort } from "../src/modules/payouts/payout-legacy-confirmation.port.js";
import type { PayoutObligationPaymentConfirmation } from "../src/modules/payouts/payout-obligation.types.js";
import { parseReconciliationWriteBody } from "../src/modules/payouts/payout.validators.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import { seedPaymentProviderConnection } from "./helpers/referenced-payment-intent-seed.js";

const databaseUrl = process.env.DATABASE_URL;

test("T-01/T-02 F1 / T-20 · parcial não distribui, quitação concorrente e replay gravam um repasse", {
  skip: !databaseUrl && "DATABASE_URL ausente",
}, async () => {
  const db = new PrismaClient({ adapter: createPgAdapter(databaseUrl!) });
  const tenantId = randomUUID();
  const connectionId = randomUUID();
  const at = new Date("2026-12-28T12:00:00Z");
  try {
    const seeded = await withTenantRls(db, tenantId, async tx => {
      await tx.tenant.create({ data: { id: tenantId, name: "F1 fixture", slug: tenantId } });
      const actor = await tx.user.create({
        data: { tenant_id: tenantId, name: "Operador", email: `${tenantId}@example.invalid` },
      });
      const branchId = await insertFilialSql(tx, tenantId);
      const yard = await tx.yard.create({
        data: { tenant_id: tenantId, branch_id: branchId, name: "Pátio sintético", address: "Rua 1", active: true },
      });
      const profile = await tx.jurisdictionProfile.create({
        data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT" },
      });
      const process = await tx.impoundProcess.create({ data: {
        tenant_id: tenantId, yard_id: yard.id, profile_id: profile.id, origin_authority: "Autoridade",
        vehicle_plate: "ABC1D23", status: "ACTIVE_CUSTODY", entered_at: at,
        regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10,
        regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
      } });
      await tx.providerConnection.create({ data: {
        id: connectionId, tenant_id: tenantId, provider: "stripe", kind: "payment", environment: "sandbox",
        label: "Stripe teste", status: "active", created_by: actor.id,
      } });
      const intent = await tx.impoundPaymentIntent.create({ data: {
        tenant_id: tenantId, process_id: process.id, amount: 100, methods: ["pix"], created_at: at,
        payer_name: "Pagador sintético", payer_document: "00000000000", provider: "stripe",
        payment_connection_id: connectionId, expires_at: new Date("2030-01-01T00:00:00Z"), settled_charge_ids: [],
      } });
      const recipient = await tx.payoutRecipient.create({ data: {
        tenant_id: tenantId, kind: "ORGANIZATION", display_name: "Gestora", effective_from: at,
        status: "ACTIVE", payment_account_ref: "fixture-account", account_confirmed_at: at,
        created_by: actor.id, updated_by: actor.id,
      } });
      await tx.tenantPayoutSetting.create({ data: {
        tenant_id: tenantId, invoice_tax_rate: 5, municipal_tax_rate: 2, valid_from: at,
      } });
      const platform = await tx.payoutRecipient.create({ data: {
        tenant_id: tenantId, kind: "PLATFORM", display_name: "Plataforma interna", effective_from: at, status: "ACTIVE",
        created_by: actor.id, updated_by: actor.id,
      } });
      await tx.platformPayoutShareRate.create({ data: {
        tenant_id: tenantId, version: 1, rate_percent: "2.50", status: "ACTIVE", effective_from: at,
        reason: "Margem interna do cenário", contract_approved_at: at, contract_approved_by: actor.id,
        created_by: actor.id, updated_by: actor.id,
      } });
      const charge = await tx.payoutCharge.create({ data: {
        tenant_id: tenantId, yard_id: yard.id, process_id: process.id, intent_id: intent.id, rule_business_at: at,
        gross_amount: "102.50", service_due_amount: 100, platform_margin_amount: "2.50", gateway_fee_amount: 0,
        tax_invoice_amount: 5, tax_municipal_amount: 2, distributable_base_amount: 93, yard_active: true,
      } });
      // O livro da cobrança grava o TOTAL cobrado do pagador: serviço 100 + margem 2,50 + tarifa Pix 2,50 = 105,00.
      await tx.billingProviderConfig.upsert({
        where: { provider: "stripe" },
        create: { provider: "stripe", kind: "payment", environment: "sandbox" },
        update: {},
      });
      const tariffId = randomUUID();
      await tx.$executeRaw`
        INSERT INTO billing_provider_tariffs
          (id, provider, currency, payment_method, card_region, installment_count, fixed_fee_cents, percentage_rate_micros, calculation_rule, effective_from)
        VALUES (${tariffId}::uuid, 'stripe', 'BRL', 'pix', 'not_applicable', 0, 250, 0, 'gross_up_minimum_net_v1', ${at})`;
      await tx.$executeRaw`
        INSERT INTO impound_payment_ledgers (
          id, tenant_id, yard_id, intent_id, operation, provider, external_reference, status, currency,
          service_due_cents, platform_margin_rate_micros, platform_margin_cents, provider_fee_cents, amount_cents,
          tariff_id, tariff_effective_from, tariff_payment_method, tariff_card_region, tariff_installment_count,
          tariff_fixed_fee_cents, tariff_percentage_rate_micros, tariff_calculation_rule, charge_business_at, request_fingerprint, created_by
        ) VALUES (
          ${randomUUID()}::uuid, ${tenantId}::uuid, ${yard.id}::uuid, ${intent.id}::uuid, 'charge:pix', 'stripe', 'ledger-fixture', 'PENDING', 'BRL',
          10000, 2500000, 250, 250, 10500,
          ${tariffId}::uuid, ${at}, 'pix', 'not_applicable', 0,
          250, 0, 'gross_up_minimum_net_v1', ${at}, ${"ab".repeat(32)}, ${actor.id}::uuid
        )`;
      const part = { tenant_id: tenantId, process_id: process.id, intent_id: intent.id, charge_id: charge.id };
      const allocation = await tx.payoutAllocation.create({ data: {
        ...part, kind: "RESIDUAL", recipient_id: recipient.id, payment_account_ref: "fixture-account", amount: 7,
      } });
      await tx.payoutHold.create({ data: {
        ...part, reason: "NO_RULE", amount: 93, remaining_amount: 93,
      } });
      await tx.payoutAllocation.update({ where: { id: allocation.id, tenant_id: tenantId }, data: { status: "SENT" } });
      const margin = await tx.payoutAllocation.create({ data: {
        ...part, kind: "PLATFORM_MARGIN", recipient_id: platform.id, amount: "2.50",
      } });
      return { process, yard, intent, recipient, allocation, margin };
    });

    const binding = {
      tenantId, yardId: seeded.yard.id, processId: seeded.process.id, intentId: seeded.intent.id,
      obligationKey: `${tenantId}:origem:fixture`, paymentRef: "ch_fixture", provider: "stripe",
      account: { scope: "organization", connectionId },
    } as const;
    const credit = {
      recipientRef: seeded.recipient.id, creditRef: "credit-fixture", accountRef: "fixture-account",
      creditedCents: 700, creditedAt: at.toISOString(),
    };
    const payment = {
      ...binding, channel: "NEW", state: "PAID", currency: "BRL", expectedCents: 10500,
      accumulatedCents: 10500, confirmedAt: at.toISOString(), evidenceRef: "requery-fixture", recipientCredits: [credit],
    } as const;
    const notice: TrustedImpoundPayment = {
      tenantId, intentId: binding.intentId, provider: "stripe", externalEventId: "evt_fixture",
      externalResourceId: "ch_fixture", receivedAt: at, chargeStatus: "paid", paidCents: 10500,
      stripeCharge: { chargeId: "ch_fixture", intentId: "pi_fixture", adjustmentPending: false },
    };
    const position = { state: "NO_LEGACY_CHARGE", obligationKey: binding.obligationKey, evidenceRef: "fixture" } as const;
    const noLegacy = { async findBySource() { return undefined; } };
    const snapshot = () => withTenantRls(db, tenantId, async tx => ({
      part: await tx.payoutAllocation.findUniqueOrThrow({ where: { id: seeded.allocation.id, tenant_id: tenantId } }),
      settlements: await tx.$queryRaw<Array<{ credit_ref: string; credited_cents: number }>>`
        SELECT credit_ref, (credited_amount * 100)::integer AS credited_cents
        FROM payout_settlements WHERE tenant_id = ${tenantId}::uuid
      `,
      receipts: await tx.payoutObligationReceipt.count({ where: { tenant_id: tenantId } }),
    }));
    const external = await withTenantRls(db, tenantId, tx => new PrismaPayoutSettlementRepository(tx).readCharge(binding));
    assert.equal(external?.grossCents, 10_500);
    assert.deepEqual(external?.allocations.map(({ id }) => id), [seeded.allocation.id]);
    const initial = await snapshot();
    const partial = await withTenantRls(db, tenantId, tx => recordConfirmedImpoundPayoutCredits(
      tx, { ...notice, chargeStatus: "partially_paid", paidCents: 10_000 }, binding,
      { ...payment, accumulatedCents: 10_000 }, position, noLegacy,
    ));
    assert.deepEqual(partial, { status: "REVIEW", reason: "UNVERIFIED_PAYMENT" });
    assert.deepEqual(await snapshot(), initial, "parcial não baixa a alocação nem grava recibo ou repasse");
    const reportedPartial = await withTenantRls(db, tenantId, tx => recordConfirmedImpoundPayoutCredits(
      tx, { ...notice, chargeStatus: "partially_paid" }, binding, payment, position, noLegacy,
    ));
    assert.deepEqual(reportedPartial, { status: "REVIEW", reason: "UNVERIFIED_PAYMENT" });
    assert.deepEqual(await snapshot(), initial, "saldo acumulado positivo não substitui a confirmação de quitação");
    const insufficient = await withTenantRls(db, tenantId, tx => recordConfirmedImpoundPayoutCredits(
      tx, { ...notice, paidCents: 10_000 }, binding,
      { ...payment, accumulatedCents: 10_000 }, position, noLegacy,
    ));
    assert.deepEqual(insufficient, { status: "REVIEW", reason: "UNVERIFIED_PAYMENT" });
    assert.deepEqual(await snapshot(), initial, "rótulo pago não substitui o total esperado");

    // GRAVE-3: um centavo a menos continua acusado; um centavo a mais não desaloja o esperado do livro (105,00).
    const oneCentShort = await withTenantRls(db, tenantId, tx => recordConfirmedImpoundPayoutCredits(
      tx, { ...notice, paidCents: 10_499 }, binding,
      { ...payment, accumulatedCents: 10_499 }, position, noLegacy,
    ));
    assert.deepEqual(oneCentShort, { status: "REVIEW", reason: "UNVERIFIED_PAYMENT" });
    assert.deepEqual(await snapshot(), initial, "um centavo a menos continua sem baixa");
    const oneCentLong = await withTenantRls(db, tenantId, tx => recordConfirmedImpoundPayoutCredits(
      tx, { ...notice, paidCents: 10_501 }, binding,
      { ...payment, expectedCents: 10_501, accumulatedCents: 10_501 }, position, noLegacy,
    ));
    assert.deepEqual(oneCentLong, { status: "REVIEW", reason: "CONFLICTING_EVIDENCE" });
    assert.deepEqual(await snapshot(), initial, "um centavo a mais não confirma o esperado do livro");

    const refused = await withTenantRls(db, tenantId, tx => recordConfirmedImpoundPayoutCredits(
      tx, notice, binding, { ...payment, recipientCredits: [{ ...credit, accountRef: "incompatible" }] }, position, noLegacy,
    ));
    assert.equal(refused.status, "REVIEW");
    assert.deepEqual(await snapshot(), initial);
    await assert.rejects(withTenantRls(db, tenantId, async tx => {
      const result = await recordConfirmedImpoundPayoutCredits(tx, notice, binding, payment, position, noLegacy);
      assert.equal(result.status, "NEW_RECEIPT");
      throw new Error("fixture: falha na unidade da baixa");
    }), /falha na unidade da baixa/);
    assert.deepEqual(await snapshot(), initial);

    let arrived = 0;
    let release: () => void = () => {};
    const bothReady = new Promise<void>(resolve => { release = resolve; });
    const confirm = (synchronize = false) => withTenantRls(db, tenantId, async tx => {
      if (synchronize) {
        arrived++;
        if (arrived === 2) release();
        await bothReady;
      }
      return recordConfirmedImpoundPayoutCredits(tx, notice, binding, payment, position, noLegacy);
    });
    const results = await Promise.all([confirm(true), confirm(true)]);
    assert.deepEqual(results.map(result => result.status).sort(), ["NEW_RECEIPT", "REPLAY"]);
    const after = await snapshot();
    assert.deepEqual(after.part, { ...initial.part, status: "SETTLED" });
    assert.deepEqual(after.settlements, [{ credit_ref: credit.creditRef, credited_cents: 700 }]);
    assert.equal(after.receipts, 1);
    const marginAfter = await withTenantRls(db, tenantId, tx =>
      tx.payoutAllocation.findUniqueOrThrow({ where: { id: seeded.margin.id, tenant_id: tenantId } }));
    assert.deepEqual(marginAfter, seeded.margin);
    assert.equal(marginAfter.payment_account_ref, null);
    assert.equal(marginAfter.status, "CALCULATED");
    assert.equal((await confirm()).status, "REPLAY");
    await withTenantRls(db, tenantId, async tx => {
      const repository = new PrismaPayoutSettlementRepository(tx);
      const differentDate = { ...credit, creditedAt: "2026-12-29T12:00:00.000Z" };
      assert.equal(await repository.hasRecordedCredit(tenantId, null, differentDate), true);
      assert.equal(await repository.hasRecordedCredit(tenantId, null, { ...credit, creditRef: "unused" }), false);
      assert.equal(await repository.hasRecordedCredit(tenantId, seeded.margin.id, credit), false);
      assert.equal(await repository.hasRecordedCredit(tenantId, seeded.allocation.id, differentDate), false);
    });
    assert.deepEqual(await snapshot(), after);
    await assert.rejects(withTenantRls(db, tenantId, tx => tx.$executeRaw`
      UPDATE payout_settlements SET credited_amount = 8 WHERE tenant_id = ${tenantId}::uuid
    `), /payout_settlement_history_immutable/);
    assert.deepEqual(await snapshot(), after);
  } finally {
    await db.$disconnect();
  }
});

test("T-07/T-27 confirma processos distintos no mesmo pátio em ambas as ordens, consulta o extrato uma vez e preserva recibo e caso no replay", {
  skip: !databaseUrl && "DATABASE_URL ausente",
}, async () => {
  const db = new PrismaClient({ adapter: createPgAdapter(databaseUrl!) });
  try {
    for (const legacyFirst of [false, true]) {
      const tenantId = randomUUID();
      const yardId = randomUUID();
      const profileId = randomUUID();
      const legacyProcessId = randomUUID();
      const modernProcessId = randomUUID();
      const obligationKey = `${tenantId}:acervo:titulo-1`;
      await withTenantRls(db, tenantId, async (tx) => {
        await tx.$executeRaw`INSERT INTO tenants (id, name, slug) VALUES (${tenantId}::uuid, 'T-27', ${tenantId})`;
        const fixtureBranchId = await insertFilialSql(tx, tenantId);
        await tx.$executeRaw`INSERT INTO yards (id, tenant_id, name, address, branch_id)
          VALUES (${yardId}::uuid, ${tenantId}::uuid, 'Pátio sintético', 'Rua Sintética, 1', ${fixtureBranchId}::uuid)`;
        await tx.$executeRaw`INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope)
          VALUES (${profileId}::uuid, ${tenantId}::uuid, 'Perfil sintético', 'PUBLIC_AGREEMENT')`;
        await tx.$executeRaw`INSERT INTO impound_processes (
          id, tenant_id, yard_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status,
          entered_at, frozen_at, custody_seq_head
        )
        SELECT onboarding.process_id, ${tenantId}::uuid, ${yardId}::uuid, ${profileId}::uuid,
          'Autoridade', true, 'Placa ilegível', 'RELEASE_IN_PROGRESS', now(), now(), 0
        FROM unnest(ARRAY[${legacyProcessId}::uuid, ${modernProcessId}::uuid]) onboarding(process_id)`;
      });
      const scope = { tenantId, yardId, obligationKey };
      const facts = {
        state: "PAID" as const, currency: "BRL", accumulatedCents: 10_000,
        confirmedAt: "2026-12-28T12:00:00Z", evidenceRef: "extrato-fixture",
        recipientCredits: [{ recipientRef: "parceiro", creditRef: "credito", creditedCents: 6000, creditedAt: "2026-12-28T12:00:00Z" }],
      };
      const legacy = { ...scope, channel: "LEGACY", paymentRef: "old", expectedCents: 10_000 } as const;
      const modern = {
        ...scope, ...facts, channel: "NEW", paymentRef: "new", expectedCents: 10_000, recipientCredits: [],
      } as const;
      const calls: string[] = [];
      const port: LegacyObligationConfirmationPort = {
        async findBySource(source) {
          assert.deepEqual(source, { ...scope, paymentRef: legacy.paymentRef });
          calls.push(source.paymentRef);
          return { ...source, ...facts };
        },
      };
      const processOf = (payment: PayoutObligationPaymentConfirmation) => payment.channel === "LEGACY" ? legacyProcessId : modernProcessId;
      const confirm = (payment: PayoutObligationPaymentConfirmation, legacyConfirmation = port) =>
        withTenantRls(db, tenantId, (tx) => persistPayoutObligationReceipt(
          { payment }, { receipts: new PrismaPayoutObligationRepository(tx, processOf(payment)), legacyConfirmation },
        ));
      const snapshot = () => withTenantRls(db, tenantId, async (tx) => ({
        receipts: await tx.$queryRaw<Array<{ kind: string; payout: string; obligation_key: string }>>`
          SELECT * FROM payout_obligation_receipts WHERE tenant_id = ${tenantId}::uuid ORDER BY kind
        `,
        cases: await tx.$queryRaw<Array<{ status: string }>>`
          SELECT * FROM duplicate_payment_refund_cases WHERE tenant_id = ${tenantId}::uuid
        `,
      }));

      const denied = await confirm(legacy, { async findBySource() { return undefined; } });
      assert.deepEqual(denied, { status: "REVIEW", reason: "UNVERIFIED_PAYMENT" });
      assert.deepEqual(await snapshot(), { receipts: [], cases: [] });
      const [first, second] = legacyFirst ? [legacy, modern] : [modern, legacy];
      const primary = await confirm(first);
      const primaryOnly = await snapshot();
      await assert.rejects(withTenantRls(db, tenantId, async (tx) => {
        const result = await persistPayoutObligationReceipt(
          { payment: second }, { receipts: new PrismaPayoutObligationRepository(tx, processOf(second)), legacyConfirmation: port },
        );
        assert.equal(result.status, "NEW_RECEIPT");
        throw new Error("fixture: rollback do produtor");
      }), /rollback do produtor/);
      assert.deepEqual(await snapshot(), primaryOnly);
      const callsBeforeConfirmation = calls.length;
      const duplicate = await confirm(second);
      assert.equal(primary.status, "NEW_RECEIPT");
      assert.equal(duplicate.status, "NEW_RECEIPT");
      if (primary.status !== "NEW_RECEIPT" || duplicate.status !== "NEW_RECEIPT") return;
      assert.equal(primary.receipt.kind, "PRIMARY");
      assert.equal(duplicate.receipt.kind, "DUPLICATE_HELD");
      assert.equal(duplicate.payout, "NO_NEW_PAYOUT");
      const before = await snapshot();
      assert.deepEqual(before.receipts.map(({ kind, payout, obligation_key }) => [kind, payout, obligation_key]), [
        ["DUPLICATE_HELD", "NO_NEW_PAYOUT", obligationKey],
        ["PRIMARY", legacyFirst ? "LEGACY_RECONCILIATION" : "HELD", obligationKey],
      ]);
      assert.deepEqual(before.cases.map((row) => row.status), [legacyFirst ? "OPEN" : "RECOVERY_REQUIRED"]);
      const callsBeforeReplay = calls.length;
      assert.deepEqual(await confirm(first), { status: "REPLAY", receipt: primary.receipt });
      assert.deepEqual(await confirm(second), { status: "REPLAY", receipt: duplicate.receipt });
      assert.equal(calls.length, callsBeforeReplay);
      assert.equal(callsBeforeReplay - callsBeforeConfirmation, legacyFirst ? 0 : 1);
      assert.deepEqual(calls, legacyFirst ? ["old"] : ["old", "old"]);
      assert.deepEqual(await snapshot(), before);

      // M54: a segunda PRIMARY tem outra referência de pagamento; só o predicado da obrigação a recusa.
      await assert.rejects(withTenantRls(db, tenantId, (tx) => tx.$executeRaw`
        INSERT INTO payout_obligation_receipts (
          tenant_id, yard_id, process_id, obligation_key, channel, payment_ref, kind, payout,
          expected_cents, accumulated_cents, currency, confirmed_at, evidence_ref, recipient_credits
        )
        SELECT tenant_id, yard_id, process_id, obligation_key, channel, 'third', kind, payout,
          expected_cents, accumulated_cents, currency, confirmed_at, evidence_ref, recipient_credits
        FROM payout_obligation_receipts WHERE tenant_id = ${tenantId}::uuid AND kind = 'PRIMARY'
      `), (error: unknown) => {
        assert.match(String(error), /payout_obligation_receipt_primary_partial/);
        return true;
      });
      assert.deepEqual(await snapshot(), before);
    }
  } finally {
    await db.$disconnect();
  }
});

// T-24 (B-LEG-M05-03 CA-04/CA-11) — RLS FORCE + papel NOSUPERUSER NOBYPASSRLS em 3 organizações:
// sem vazamento de leitura nem de escrita entre tenants. `tenant_id` no corpo da confirmação é
// recusado pela allowlist, e um ator com tenant forjado nunca alcança a cobrança de outro tenant.
// Mutação de controle: M-RLS (retirar FORCE ou trocar o GUC para tenant errado na
// `payout_charges_tenant_isolation`) deixa este teste vermelho.
test("T-24 · 3 tenants sob NOSUPERUSER NOBYPASSRLS não leem nem escrevem cruzado; corpo tenant_id é recusado", {
  skip: !databaseUrl && "DATABASE_URL ausente",
}, async () => {
  const connectionString = databaseUrl!;
  const admin = createPrismaClient(connectionString);
  const role = await createEphemeralRole(admin, connectionString, createPrismaClient);
  const at = new Date("2026-12-28T12:00:00Z");

  type SeededCharge = { tenantId: string; processId: string; chargeId: string; intentId: string; yardId: string };
  const seed = async (plate: string): Promise<SeededCharge> => {
    const tenantId = randomUUID();
    await admin.tenant.create({ data: { id: tenantId, name: `T-24 ${plate}`, slug: `t24-${plate.toLowerCase()}-${tenantId.slice(0, 8)}` } });
    const branchId = await insertFilialSql(admin, tenantId);
    const yard = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: "Pátio T-24", address: "Rua 1", timezone: "America/Sao_Paulo", active: true } });
    const profile = await admin.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
    const process = await admin.impoundProcess.create({ data: {
      tenant_id: tenantId, yard_id: yard.id, profile_id: profile.id, origin_authority: "Autoridade",
      vehicle_plate: plate, status: "ACTIVE_CUSTODY", entered_at: at,
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10,
      regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
      regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
    const connectionId = await withTenantRls(admin, tenantId, tx => seedPaymentProviderConnection(tx, tenantId, "stripe"));
    const intent = await admin.impoundPaymentIntent.create({ data: {
      tenant_id: tenantId, process_id: process.id, payment_connection_id: connectionId,
      amount: 100, methods: ["pix"], created_at: at,
      payer_name: "Pagador sintético", payer_document: "00000000000", provider: "stripe",
      expires_at: new Date("2030-01-01T00:00:00Z"), settled_charge_ids: [],
    } });
    // O banco confere a cobrança contra os impostos vigentes e exige o livro equilibrado no commit.
    const actor = await admin.user.create({ data: { tenant_id: tenantId, name: "Operador", email: `operador-${tenantId}@example.invalid` } });
    const recipient = await admin.payoutRecipient.create({ data: {
      tenant_id: tenantId, kind: "ORGANIZATION", display_name: "Gestora", effective_from: at, status: "ACTIVE",
      payment_account_ref: "fixture-account", account_confirmed_at: at, created_by: actor.id, updated_by: actor.id,
    } });
    await admin.tenantPayoutSetting.create({ data: { tenant_id: tenantId, invoice_tax_rate: 5, municipal_tax_rate: 2, valid_from: at } });
    const charge = await withTenantRls(admin, tenantId, async (tx) => {
      const created = await tx.payoutCharge.create({ data: {
        tenant_id: tenantId, yard_id: yard.id, process_id: process.id, intent_id: intent.id, rule_business_at: at,
        gross_amount: 100, service_due_amount: 100, platform_margin_amount: 0, gateway_fee_amount: 0,
        tax_invoice_amount: 5, tax_municipal_amount: 2, distributable_base_amount: 93, yard_active: true,
      } });
      const part = { tenant_id: tenantId, charge_id: created.id, process_id: process.id, intent_id: intent.id };
      await tx.payoutAllocation.create({ data: {
        ...part, kind: "RESIDUAL", recipient_id: recipient.id, amount: 7, payment_account_ref: "fixture-account",
      } });
      await tx.payoutHold.create({ data: { ...part, reason: "NO_RULE", amount: 93, remaining_amount: 93 } });
      return created;
    });
    await admin.impoundPaymentIntent.update({ where: { id: intent.id }, data: { status: "settled", paid_amount: 100, applied_amount: 100, settled_at: at } });
    return { tenantId, processId: process.id, chargeId: charge.id, intentId: intent.id, yardId: yard.id };
  };

  const orgA = await seed("T24A101");
  const orgB = await seed("T24B202");
  const orgC = await seed("T24C303");

  try {
    // M-RLS: o papel de teste não é dono da tabela. A leitura sozinha não detecta a retirada de FORCE.
    const [policy] = await role.client.$queryRaw<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>`
      SELECT relrowsecurity, relforcerowsecurity FROM pg_class
      WHERE oid = 'public.payout_charges'::regclass
    `;
    assert.deepEqual(policy, { relrowsecurity: true, relforcerowsecurity: true }, "payout_charges exige ENABLE e FORCE");

    // LEITURA — sem o GUC de tenant, a policy casa com NULL e o papel enxerga zero linhas; com o
    // GUC da organização, enxerga apenas as linhas dela.
    assert.equal(await role.client.payoutCharge.count(), 0, "sem contexto de tenant, NOSUPERUSER NOBYPASSRLS não enxerga cobrança alguma");
    for (const org of [orgA, orgB, orgC]) {
      const rows = await withTenantRls(role.client, org.tenantId, (tx) => tx.payoutCharge.findMany());
      assert.deepEqual(rows.map((row) => [row.tenant_id, row.id]), [[org.tenantId, org.chargeId]], "a organização vê somente a própria cobrança");
    }
    assert.equal(await withTenantRls(role.client, orgA.tenantId, (tx) => tx.payoutCharge.count({ where: { id: orgB.chargeId } })), 0, "A não enxerga a cobrança de B");
    assert.equal(await withTenantRls(role.client, orgA.tenantId, (tx) => tx.payoutCharge.count({ where: { id: orgC.chargeId } })), 0, "A não enxerga a cobrança de C");

    // Porta de leitura da conferência: um ator com tenant forjado (B) nunca alcança a intenção de A.
    const writer = new RlsPrismaPayoutReconciliationWriter(role.client);
    assert.equal(await writer.findCharge({ tenantId: orgA.tenantId }, orgB.intentId), null, "GUC de A não devolve a intenção de B");
    assert.equal(await writer.findCharge({ tenantId: orgB.tenantId }, orgA.intentId), null, "GUC de B não devolve a intenção de A");

    // ESCRITA — a policy WITH CHECK recusa inserir um retido de outro tenant sob o GUC de A. A cobrança tem gatilho
    // anterior à policy que recusaria por outro motivo; o retido chega à própria policy.
    await assert.rejects(withTenantRls(role.client, orgA.tenantId, (tx) => tx.payoutHold.create({ data: {
      tenant_id: orgB.tenantId, charge_id: orgB.chargeId, process_id: orgB.processId, intent_id: orgB.intentId,
      reason: "NO_RULE", amount: 1, remaining_amount: 1,
    } })), /row-level security|row level security/i, "o NOSUPERUSER NOBYPASSRLS não escreve retido de outro tenant");
    assert.equal(await admin.payoutHold.count({ where: { tenant_id: orgB.tenantId } }), 1, "a tentativa cruzada não gravou nada");

    // tenant_id no corpo da confirmação — a allowlist recusa a chave antes de qualquer leitura/escrita.
    assert.throws(() => parseReconciliationWriteBody({
      paymentRef: "ch_ref", currency: "BRL", accumulatedCents: 10_000, confirmedAt: "2026-12-28T12:00:00Z",
      evidenceRef: "evt_1", obligationKey: `${orgA.tenantId}:titulo:1`, expectedCents: 10_000, recipientCredits: [], state: "PAID",
      tenant_id: orgB.tenantId,
    }), /invalid_request|Invalid payout request/);

    await assertPayoutRoutesIsolation(admin, role.client, orgA, orgB, orgC);
  } finally {
    await role.drop();
    await admin.$disconnect();
  }
});

type T24Organization = { tenantId: string; chargeId: string; intentId: string };

/** T-24 pela rota: sessão e permissões persistidas, listas/GET/POST, claims forjadas e `tenant_id` no pedido. */
async function assertPayoutRoutesIsolation(
  admin: PrismaClient, client: PrismaClient, orgA: T24Organization, orgB: T24Organization, orgC: T24Organization,
) {
  const [
    { default: express }, { attachAuthenticatedActor }, { signAccessToken }, { createPersistentAuthorizationResolver },
    { RlsUserAccessScopeRepository }, { createPayoutRouter }, { PayoutLedgerService }, { RlsPrismaPayoutLedgerReader },
    { PayoutReconciliationService }, { RlsPrismaPayoutReconciliationReader }, { ensurePermission },
  ] = await Promise.all([
    import("express"), import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auth/services/jwt.service.js"),
    import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js"),
    import("../src/modules/core-saas/repositories/user-access-scope.repository.js"),
    import("../src/modules/payouts/payout.routes.js"), import("../src/modules/payouts/payout-ledger.service.js"),
    import("../src/modules/payouts/payout-ledger.prisma.js"), import("../src/modules/payouts/payout-reconciliation.service.js"),
    import("../src/modules/payouts/payout-reconciliation-prisma.repository.js"), import("./helpers/db-permissions.js"),
  ]);
  const organizations = [orgA, orgB, orgC];
  const users: Array<{ id: string; email: string }> = [];
  for (const org of organizations) {
    const user = await admin.user.create({
      data: { tenant_id: org.tenantId, name: "Financeiro", email: `${org.tenantId}@example.invalid`, status: "active" },
    });
    await withTenantRls(admin, org.tenantId, async (tx) => {
      const role = await tx.role.create({ data: { tenant_id: org.tenantId, scope: "tenant", key: "finance", name: "Financeiro" } });
      for (const key of ["payouts:read", "payouts:reconcile", "screen:finance.payouts"]) {
        const permission = await ensurePermission(tx, key);
        await tx.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
      }
      await tx.userRoleAssignment.create({ data: { tenant_id: org.tenantId, role_id: role.id, user_id: user.id } });
      await tx.userAccessScope.create({
        data: { tenant_id: org.tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id },
      });
    });
    users.push({ id: user.id, email: user.email });
  }
  const scopes = new RlsUserAccessScopeRepository(client);
  const reach = ({ tenantId, actorUserId }: { tenantId: string; actorUserId: string }) =>
    scopes.readEffectiveReachForTenant(actorUserId, tenantId);
  const writer = new RlsPrismaPayoutReconciliationWriter(client);
  const app = express();
  app.use(express.json());
  app.use("/api/v1", attachAuthenticatedActor(), createPayoutRouter(
    undefined,
    async () => new PayoutLedgerService(new RlsPrismaPayoutLedgerReader(client), () => new Date(), reach),
    createPersistentAuthorizationResolver(client),
    async () => new PayoutReconciliationService(new RlsPrismaPayoutReconciliationReader(client), reach, writer, client),
  ));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const base = `http://127.0.0.1:${address.port}/api/v1/payouts`;
    const sign = (user: number, tenantId: string, role = "finance") =>
      signAccessToken({ user_id: users[user]!.id, tenant_id: tenantId, email: users[user]!.email, roles: [role] });
    const call = async (token: string, path: string, data?: object, headers: Record<string, string> = {}) => {
      const response = await fetch(base + path, {
        method: data ? "POST" : "GET",
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", ...headers },
        body: data ? JSON.stringify(data) : undefined,
      });
      const text = await response.text();
      return { status: response.status, text, body: JSON.parse(text) };
    };
    const snapshot = () => Promise.all(organizations.map((org) => withTenantRls(admin, org.tenantId, async (tx) => ({
      charges: await tx.payoutCharge.findMany({ where: { tenant_id: org.tenantId } }),
      holds: await tx.payoutHold.findMany({ where: { tenant_id: org.tenantId } }),
      receipts: await tx.payoutObligationReceipt.count({ where: { tenant_id: org.tenantId } }),
      outbox: await tx.payoutOutboxEvent.count({ where: { tenant_id: org.tenantId } }),
    }))));
    const before = await snapshot();
    const assertion = {
      paymentRef: "ch_ref", currency: "BRL", accumulatedCents: 10_000, confirmedAt: "2026-12-28T12:00:00Z",
      evidenceRef: "evt_1", obligationKey: `${orgB.tenantId}:titulo:1`, expectedCents: 10_000, recipientCredits: [], state: "PAID",
    };

    // Listas e detalhe: cada organização vê só o que é dela.
    for (const [index, org] of organizations.entries()) {
      const token = await sign(index, org.tenantId);
      const list = await call(token, "");
      assert.equal(list.status, 200, list.text);
      assert.deepEqual([list.body.total, list.body.items.map((row: { chargeId: string }) => row.chargeId)], [1, [org.chargeId]]);
      const summary = await call(token, "/summary");
      assert.deepEqual([summary.status, summary.body.retained], [200, { amount: "93.00", count: 1 }]);
      assert.equal((await call(token, `/${org.chargeId}`)).status, 200);
      assert.equal((await call(token, `/reconciliation/${org.intentId}`)).status, 200);
      for (const other of organizations.filter((candidate) => candidate !== org)) {
        assert.equal((await call(token, `/${other.chargeId}`)).status, 404);
        assert.equal((await call(token, `/reconciliation/${other.intentId}`)).status, 404);
        assert.equal((await call(token, `/reconciliation/${other.intentId}`, assertion)).status, 404);
      }
    }

    // `tenant_id` mandado pelo cliente: recusado no corpo e na busca; o cabeçalho não troca a organização da sessão.
    // 422 é o contrato publicado: "Parâmetro desconhecido ou inválido retorna 422" (API_CONTRACTS.md, repasses).
    const tokenA = await sign(0, orgA.tenantId);
    assert.equal((await call(tokenA, `/reconciliation/${orgA.intentId}`, { ...assertion, tenant_id: orgB.tenantId })).status, 422);
    assert.equal((await call(tokenA, `?tenant_id=${orgB.tenantId}`)).status, 422);
    assert.equal((await call(tokenA, `/summary?tenantId=${orgB.tenantId}`)).status, 422);
    const header = await call(tokenA, "", undefined, { "x-tenant-id": orgB.tenantId });
    assert.ok(!header.text.includes(orgB.chargeId), header.text);

    // Claims forjadas: assinatura válida apontando para organização em que o usuário não existe.
    for (const role of ["finance", "tenant_admin", "platform_admin"]) {
      const forged = await sign(0, orgB.tenantId, role);
      for (const [path, data] of [
        ["", undefined], ["/summary", undefined], [`/${orgB.chargeId}`, undefined], [`/reconciliation/${orgB.intentId}`, undefined],
        [`/reconciliation/${orgB.intentId}`, assertion],
      ] as const) {
        const denied = await call(forged, path, data);
        assert.ok(denied.status === 401 || denied.status === 403, `${role} ${path}: ${denied.status}`);
        assert.ok(!denied.text.includes(orgB.chargeId), `${role} ${path}`);
      }
    }
    // Claims adulteradas sem nova assinatura.
    const [head, payload, signature] = tokenA.split(".");
    const claims = JSON.parse(Buffer.from(payload!, "base64url").toString("utf8")) as Record<string, unknown>;
    const tampered = `${head}.${Buffer.from(JSON.stringify({ ...claims, tenant_id: orgB.tenantId })).toString("base64url")}.${signature}`;
    assert.equal((await call(tampered, "")).status, 401);

    assert.deepEqual(await snapshot(), before, "nenhuma recusa escreve em organização alguma");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}
