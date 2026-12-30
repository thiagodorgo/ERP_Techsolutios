import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsPrismaPayoutReconciliationReader, RlsPrismaPayoutReconciliationWriter } from "../src/modules/payouts/payout-reconciliation-prisma.repository.js";
import { toPayoutReconciliation } from "../src/modules/payouts/payout-reconciliation.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { seedLedgerCharge } from "./helpers/payout-ledger-seed.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

// B-LEG-M05-03 (F3) — a conferência do pagamento lida no PostgreSQL, sob papel sem bypass de RLS.

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "DATABASE_URL é obrigatória em backend-postgres");
const admin = createPrismaClient(connectionString);
const start = new Date("2025-01-01T00:00:00Z");
const businessAt = new Date("2026-06-01T00:00:00Z");
const paidAt = "2026-07-10T15:00:00Z";
let role: EphemeralRole;

before(async () => {
  role = await createEphemeralRole(admin, connectionString, createPrismaClient);
});

after(async () => {
  try { await role?.drop(); } finally { await admin.$disconnect(); }
});

async function seedOrganization() {
  const slug = `payout-reconcile-${randomUUID()}`;
  const { id: tenantId } = await admin.tenant.create({ data: { name: slug, slug } });
  const { id: actorId } = await admin.user.create({ data: { tenant_id: tenantId, name: "Operador", email: `${tenantId}@example.invalid` } });
  const { id: jurisdictionId } = await admin.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
  await admin.tenantPayoutSetting.create({ data: { tenant_id: tenantId, invoice_tax_rate: "5", municipal_tax_rate: "2", valid_from: start } });
  const organizationAccountRef = "fixture-organization";
  const { id: organizationId } = await admin.payoutRecipient.create({ data: {
    tenant_id: tenantId, yard_id: null, kind: "ORGANIZATION", display_name: "Organização", effective_from: start, created_by: actorId, updated_by: actorId,
    status: "ACTIVE", payment_account_ref: organizationAccountRef, account_confirmed_at: start,
  } });
  const branchId = await insertFilialSql(admin, tenantId);
  const yard = async (name: string) => (await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name, address: "Rua 1", timezone: "America/Sao_Paulo" } })).id;
  return { tenantId, jurisdictionId, organizationId, organizationAccountRef, yard };
}
type Organization = Awaited<ReturnType<typeof seedOrganization>>;

/** Cobrança de R$ 100,00 sem regra: R$ 7,00 da organização e R$ 93,00 retidos. */
async function seedPayment(org: Organization, yardId: string, plate: string) {
  const seeded = await seedLedgerCharge(admin, role.client, org, yardId, plate, start, businessAt);
  const charge = await admin.payoutCharge.findUniqueOrThrow({ where: { id: seeded.chargeId } });
  return { ...seeded, yardId, intentId: charge.intent_id, processId: charge.process_id };
}
type Payment = Awaited<ReturnType<typeof seedPayment>>;

async function saveReceipt(org: Organization, payment: Payment, input: {
  channel: "NEW" | "LEGACY"; duplicate?: boolean; paymentRef: string; obligationKey: string; accumulatedCents?: number; expectedCents?: number; provider?: string;
}) {
  const { channel, duplicate = false, paymentRef, obligationKey, accumulatedCents = 10_000, expectedCents = 10_000, provider = "stripe" } = input;
  return withTenantRls(role.client, org.tenantId, async (tx) => {
    if (channel === "NEW") {
      await tx.impoundPaymentReceipt.create({ data: {
        tenant_id: org.tenantId, intent_id: payment.intentId, provider, external_charge_id: paymentRef, provider_payment_intent_id: `pi_${paymentRef}`,
        gross_cents: BigInt(accumulatedCents), service_cents: 10_000n, applied_service_cents: 10_000n, provider_paid_at: new Date(paidAt),
      } });
    }
    const receipt = await tx.payoutObligationReceipt.create({ data: {
      tenant_id: org.tenantId, yard_id: payment.yardId, process_id: payment.processId, obligation_key: obligationKey, channel, payment_ref: paymentRef,
      kind: duplicate ? "DUPLICATE_HELD" : "PRIMARY", payout: duplicate ? "NO_NEW_PAYOUT" : "RELEASABLE", expected_cents: BigInt(expectedCents),
      accumulated_cents: BigInt(accumulatedCents), currency: "BRL", confirmed_at: paidAt, evidence_ref: "evidencia-fixture", recipient_credits: [],
    } });
    if (duplicate) await tx.duplicatePaymentRefundCase.create({ data: { tenant_id: org.tenantId, receipt_id: receipt.id, status: "OPEN" } });
    return receipt.id;
  });
}

test("F3 · conferência acompanha os fatos gravados e respeita pátio, processo e organização", async () => {
  const org = await seedOrganization(), other = await seedOrganization();
  const north = await org.yard("Pátio Norte"), south = await org.yard("Pátio Sul");
  const payment = await seedPayment(org, north, "ABC1D23");
  const sibling = await seedPayment(org, north, "XYZ9K88");
  const foreign = await seedPayment(other, await other.yard("Pátio alheio"), "QWE4R56");
  const reader = new RlsPrismaPayoutReconciliationReader(role.client);
  const whole = { tenantId: org.tenantId };
  const read = async () => {
    const facts = await reader.find(whole, payment.intentId);
    assert.ok(facts);
    return toPayoutReconciliation(facts);
  };
  const credits = { parts: 1, settledParts: 0, amount: "7.00", creditedAmount: "0.00", retainedAmount: "93.00" };

  const pending = await read();
  assert.deepEqual([pending.state, pending.paidAt, pending.payoutId, pending.expectedAmount], ["not_settled", null, payment.chargeId, "100.00"]);
  assert.deepEqual(pending.credits, credits);

  await payment.settle(paidAt);
  const ref = `ch_${randomUUID()}`, obligationKey = `${org.tenantId}:titulo:1`;
  // Mesma referência e mesma obrigação noutra organização, e outro pagamento no mesmo pátio: nada disso é deste pagamento.
  await saveReceipt(other, foreign, { channel: "NEW", paymentRef: ref, obligationKey, provider: "asaas" });
  await saveReceipt(org, sibling, { channel: "NEW", paymentRef: `ch_${randomUUID()}`, obligationKey: `${org.tenantId}:titulo:2`, accumulatedCents: 20_000 });
  const settled = await read();
  assert.deepEqual([settled.state, settled.receipts, settled.divergences], ["awaiting_confirmation", [], []], "quitação sem recibo não vira repasse");

  const receiptId = await saveReceipt(org, payment, { channel: "NEW", paymentRef: ref, obligationKey });
  const own = { ownPayment: true, channel: "NEW", kind: "PRIMARY", expectedAmount: "100.00", receivedAmount: "100.00", confirmedAt: paidAt, refundCase: null };
  const confirmed = await read();
  assert.deepEqual([confirmed.state, confirmed.receipts, confirmed.credits], ["awaiting_credits", [own], credits]);

  await withTenantRls(role.client, org.tenantId, async (tx) => {
    const part = await tx.payoutAllocation.findFirstOrThrow({ where: { tenant_id: org.tenantId, charge_id: payment.chargeId } });
    await tx.payoutAllocation.update({ where: { id: part.id, tenant_id: org.tenantId }, data: { status: "SENT" } });
    await tx.$executeRaw`INSERT INTO payout_settlements (tenant_id, allocation_id, receipt_id, credit_ref, credited_amount, credited_at)
      VALUES (${org.tenantId}::uuid, ${part.id}::uuid, ${receiptId}::uuid, 'credito-fixture', 7, ${new Date(paidAt)})`;
  });
  const credited = await read();
  assert.deepEqual([credited.state, credited.credits], ["awaiting_credits", { ...credits, settledParts: 1, creditedAmount: "7.00" }], "o retido ainda impede fechar");

  await saveReceipt(org, payment, { channel: "LEGACY", duplicate: true, paymentRef: `antigo-${ref}`, obligationKey });
  const duplicated = await read();
  assert.deepEqual([duplicated.state, duplicated.divergences], ["needs_review", ["duplicate_payment"]]);
  assert.deepEqual(duplicated.receipts, [own, { ...own, ownPayment: false, channel: "LEGACY", kind: "DUPLICATE_HELD", refundCase: "OPEN" }]);

  assert.equal((await reader.find({ ...whole, yardIds: [north] }, payment.intentId))?.payoutId, payment.chargeId);
  assert.equal(await reader.find({ ...whole, yardIds: [south] }, payment.intentId), null);
  assert.equal(await reader.find({ ...whole, yardIds: [] }, payment.intentId), null);
  assert.equal(await reader.find({ tenantId: other.tenantId }, payment.intentId), null);
  assert.equal(await reader.find(whole, foreign.intentId), null);
});

test("F3 · N1: findCharge de reconciliação lê dentro de withTenantRls (papel NOBYPASSRLS enxerga a cobrança)", async () => {
  const org = await seedOrganization();
  const yardId = await org.yard("Pátio Norte");
  const payment = await seedPayment(org, yardId, "N1C4R77");
  const writer = new RlsPrismaPayoutReconciliationWriter(role.client);
  const target = await writer.findCharge({ tenantId: org.tenantId }, payment.intentId);
  assert.ok(target, "a cobrança existe para o papel sem bypass de RLS");
  assert.deepEqual([target!.processId, target!.yardId], [payment.processId, yardId]);
  assert.equal(await writer.findCharge({ tenantId: org.tenantId }, randomUUID()), null);
});

test("F3 · GRAVE-3: o esperado é o total do livro (com tarifa) e um centavo a mais vira divergência", async () => {
  const org = await seedOrganization();
  const yardId = await org.yard("Pátio Com Tarifa");
  // O livro da cobrança grava serviço 100,00 + tarifa Pix = total do livro; o bruto do repasse segue sem tarifa.
  // GR-02: cada pagamento usa uma vigência própria — duas tarifas da mesma dimensão na mesma vigência violariam a unique.
  const withBook = async (payment: Payment, effectiveFrom: Date, feeCents = 250) => {
    const amountCents = 10_000 + feeCents;
    await withTenantRls(admin, org.tenantId, async (tx) => {
      await tx.billingProviderConfig.upsert({
        where: { provider: "stripe" },
        create: { provider: "stripe", kind: "payment", environment: "sandbox" },
        update: {},
      });
      const tariffId = randomUUID();
      await tx.$executeRaw`
        INSERT INTO billing_provider_tariffs
          (id, provider, currency, payment_method, card_region, installment_count, fixed_fee_cents, percentage_rate_micros, calculation_rule, effective_from)
        VALUES (${tariffId}::uuid, 'stripe', 'BRL', 'pix', 'not_applicable', 0, ${feeCents}, 0, 'gross_up_minimum_net_v1', ${effectiveFrom})`;
      await tx.$executeRaw`
        INSERT INTO impound_payment_ledgers (
          id, tenant_id, yard_id, intent_id, operation, provider, external_reference, status, currency,
          service_due_cents, platform_margin_rate_micros, platform_margin_cents, provider_fee_cents, amount_cents,
          tariff_id, tariff_effective_from, tariff_payment_method, tariff_card_region, tariff_installment_count,
          tariff_fixed_fee_cents, tariff_percentage_rate_micros, tariff_calculation_rule, charge_business_at, request_fingerprint, created_by
        ) VALUES (
          ${randomUUID()}::uuid, ${org.tenantId}::uuid, ${yardId}::uuid, ${payment.intentId}::uuid, 'charge:pix', 'stripe', 'ledger-fixture', 'PENDING', 'BRL',
          10000, 0, 0, ${feeCents}, ${amountCents},
          ${tariffId}::uuid, ${effectiveFrom}, 'pix', 'not_applicable', 0,
          ${feeCents}, 0, 'gross_up_minimum_net_v1', ${businessAt}, ${"ab".repeat(32)}, NULL
        )`;
    });
  };

  const exact = await seedPayment(org, yardId, "ABC1D23");
  const overpaid = await seedPayment(org, yardId, "XYZ9K88");
  const bookAboveReceipt = await seedPayment(org, yardId, "PLA7X90");
  const exactFrom = start;
  const overpaidFrom = new Date(Date.UTC(2025, 0, 2));
  const bookAboveFrom = new Date(Date.UTC(2025, 0, 3));
  await withBook(exact, exactFrom);
  await withBook(overpaid, overpaidFrom);
  await withBook(bookAboveReceipt, bookAboveFrom, 500);

  const reader = new RlsPrismaPayoutReconciliationReader(role.client);
  const read = async (payment: Payment) => {
    const facts = await reader.find({ tenantId: org.tenantId }, payment.intentId);
    assert.ok(facts);
    return toPayoutReconciliation(facts);
  };

  assert.equal((await read(exact)).expectedAmount, "102.50", "o esperado é o total cobrado, tarifa inclusa");
  await exact.settle(paidAt);
  await overpaid.settle(paidAt);
  await bookAboveReceipt.settle(paidAt);
  await saveReceipt(org, exact, { channel: "NEW", paymentRef: `ch_${randomUUID()}`, obligationKey: `${org.tenantId}:titulo:1`, expectedCents: 10_250, accumulatedCents: 10_250 });
  await saveReceipt(org, overpaid, { channel: "NEW", paymentRef: `ch_${randomUUID()}`, obligationKey: `${org.tenantId}:titulo:2`, expectedCents: 10_250, accumulatedCents: 10_251 });
  // GR-03: o esperado é o total do livro (105,00), não o recibo histórico (102,50); receber exatamente 105,00 fecha sem divergência.
  await saveReceipt(org, bookAboveReceipt, { channel: "NEW", paymentRef: `ch_${randomUUID()}`, obligationKey: `${org.tenantId}:titulo:3`, expectedCents: 10_250, accumulatedCents: 10_500 });

  const exactView = await read(exact);
  assert.deepEqual([exactView.state, exactView.divergences], ["awaiting_credits", []], "pagamento exato com tarifa fecha sem divergência");
  assert.deepEqual(exactView.receipts.map((receipt) => [receipt.expectedAmount, receipt.receivedAmount]), [["102.50", "102.50"]]);
  const overpaidView = await read(overpaid);
  assert.deepEqual([overpaidView.state, overpaidView.divergences], ["needs_review", ["paid_above_expected"]], "um centavo a mais continua acusado");
  const bookAboveView = await read(bookAboveReceipt);
  assert.equal(bookAboveView.expectedAmount, "105.00", "o cabeçalho projeta o total do livro, tarifa inclusa");
  assert.deepEqual(bookAboveView.receipts.map((receipt) => [receipt.expectedAmount, receipt.receivedAmount]), [["102.50", "105.00"]]);
  assert.deepEqual([bookAboveView.state, bookAboveView.divergences], ["awaiting_credits", []], "receber o total do livro sobre recibo histórico menor não é pagamento a maior");
});
