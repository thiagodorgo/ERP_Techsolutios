import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma } from "@prisma/client";
import { createPrismaImpoundLedgerInputs } from "../src/modules/impound-payments/impound-payment-ledger-inputs.prisma.js";
import { buildLedgerSnapshot } from "../src/modules/impound-payments/impound-payment-ledger.service.js";

test("T-REISSUE-RUNTIME · Pix usa tarifa vigente e compõe os dois livros", async () => {
  const at = new Date("2026-12-29T08:00:00Z");
  const request = { tenantId: "org", processId: "process", yardId: "yard", serviceDueCents: 10_000, method: "pix", at } as const;
  const tx = {
    yard: { findFirst: async () => ({ active: true }) },
    payoutRule: { findMany: async () => [] },
    tenantPayoutSetting: { findMany: async () => [{ id: "tax", invoice_tax_rate: 20, municipal_tax_rate: 0, valid_from: at, valid_to: null }] },
    yardPayoutTaxSetting: { findMany: async () => [] },
    payoutPlatformMarginRule: { findMany: async () => [{ id: "margin", status: "ACTIVE", version: 1, percentage: 1,
      effective_from: at, effective_to: null, contract_approved_at: at }] },
    payoutRecipient: { findMany: async () => [
      { id: "manager", kind: "ORGANIZATION", status: "ACTIVE", payment_account_ref: "manager-account", account_confirmed_at: at },
      { id: "platform", kind: "PLATFORM", status: "ACTIVE", payment_account_ref: null, account_confirmed_at: null },
    ] },
  };
  let tariffReads = 0;
  const client = {
    ...tx,
    billingProviderTariff: {
      findFirst: async (query: { where: Record<string, unknown> }) => {
        tariffReads += 1;
        assert.deepEqual(query.where, { provider: "stripe", currency: "BRL", payment_method: "pix",
          card_region: "not_applicable", installment_count: 0, effective_from: { lte: at } });
        return { id: "tariff", payment_method: "pix", card_region: "not_applicable", installment_count: 0,
          fixed_fee_cents: 250, percentage_rate_micros: 0, effective_from: at, created_at: at, created_by: null };
      },
    },
  } as unknown as Prisma.TransactionClient;
  const port = createPrismaImpoundLedgerInputs(client);
  const result = await port.resolve(request);
  assert.ok(result.ok && result.payout, JSON.stringify(result.ok ? { ok: result.ok } : result));
  assert.equal(tariffReads, 1);
  assert.deepEqual(await port.resolve({ ...request, method: "credit_card" }),
    { ok: false, reason: "provider_tariff_dimensions_unresolved" });
  assert.equal(tariffReads, 1);
  assert.equal(result.payout.plan.gatewayFeeCents, 0n);
  assert.equal(result.payout.plan.platformMarginCents, 100n);
  assert.equal(result.payout.plan.grossCents, 10_100n);
  assert.equal(result.payout.plan.holds[0]?.amountCents, 8_000n);
  const charge = buildLedgerSnapshot({
    ...result.value, tenantId: "org", intentId: "intent", operation: "charge:pix", createdBy: null,
  });
  assert.deepEqual([charge.amountCents, charge.providerFeeCents, charge.platformMarginCents], [10_350, 250, 100]);
  assert.deepEqual(charge.parts.map(part => [part.kind, part.amountCents]), [
    ["YARD", 8_000], ["MANAGER", 2_000], ["PLATFORM_MARGIN", 100],
  ]);
});

const AT = new Date("2026-12-29T08:00:00Z");
type Margin = {
  id: string;
  percentage: number;
  effective_from: Date;
  effective_to: Date | null;
  contract_approved_at: Date | null;
};

/** Exercita a composição real do livro; só as leituras do banco são substituídas. */
async function compose(margins: readonly Margin[]) {
  const client = {
    yard: { findFirst: async () => ({ active: true }) },
    payoutRule: { findMany: async () => [] },
    tenantPayoutSetting: { findMany: async () => [{ id: "tax", invoice_tax_rate: 20, municipal_tax_rate: 0, valid_from: AT, valid_to: null }] },
    yardPayoutTaxSetting: { findMany: async () => [] },
    payoutPlatformMarginRule: { findMany: async () => margins.map(row => ({ ...row, status: "ACTIVE", version: 1 })) },
    payoutRecipient: { findMany: async () => [
      { id: "manager", kind: "ORGANIZATION", status: "ACTIVE", payment_account_ref: "manager-account", account_confirmed_at: AT },
      { id: "platform", kind: "PLATFORM", status: "ACTIVE", payment_account_ref: null, account_confirmed_at: null },
    ] },
    billingProviderTariff: { findFirst: async () => ({ id: "tariff", payment_method: "pix", card_region: "not_applicable", installment_count: 0,
      fixed_fee_cents: 250, percentage_rate_micros: 0, effective_from: AT, created_at: AT, created_by: null }) },
  } as unknown as Prisma.TransactionClient;
  const result = await createPrismaImpoundLedgerInputs(client).resolve({
    tenantId: "org", processId: "process", yardId: "yard", serviceDueCents: 10_000, method: "pix", at: AT,
  });
  if (!result.ok) return { reason: result.reason };

  const ledger = buildLedgerSnapshot({ ...result.value, tenantId: "org", intentId: "intent", operation: "charge:pix", createdBy: null });
  return { ledger: ledger.parts.map((part) => [part.kind, part.amountCents]), charged: ledger.amountCents };
}

test("T-MARGEM-FONTE · cobrança distingue zero aprovado de margem indisponível", async () => {
  const zero = { id: "zero", percentage: 0, effective_from: AT, effective_to: null, contract_approved_at: AT };
  const future = { ...zero, id: "future", percentage: 10, effective_from: new Date(AT.getTime() + 1) };
  const expired = { ...zero, id: "expired", percentage: 9, effective_from: new Date(AT.getTime() - 1), effective_to: AT };
  const unapproved = { ...zero, id: "unapproved", percentage: 8, contract_approved_at: null };
  const unavailable = [future, expired, unapproved];
  assert.deepEqual(await compose([]), { reason: "platform_margin_not_configured" });
  assert.deepEqual(await compose(unavailable), { reason: "platform_margin_not_configured" });
  assert.deepEqual(await compose([zero, { ...zero, id: "overlap" }]), { reason: "platform_margin_ambiguous" });
  const approved = await compose([...unavailable, zero]);
  assert.deepEqual([approved.ledger, approved.charged], [[["YARD", 8_000], ["MANAGER", 2_000]], 10_250]);
});
