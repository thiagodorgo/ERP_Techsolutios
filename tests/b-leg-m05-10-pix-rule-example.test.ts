import assert from "node:assert/strict";
import test from "node:test";
import { createPrismaImpoundLedgerInputs } from "../src/modules/impound-payments/impound-payment-ledger-inputs.prisma.js";
import type { buildLedgerSnapshot } from "../src/modules/impound-payments/impound-payment-ledger.service.js";
import { ImpoundPaymentService } from "../src/modules/impound-payments/impound-payment.service.js";
import { RlsPrismaPayoutRepository } from "../src/modules/payouts/payout-prisma.repository.js";

const since = new Date("2026-12-01T00:00:00Z");
const at = new Date("2026-12-28T00:00:00Z");
const normalized = (value: number) => (value / 100).toFixed(2);
const view = (value: { gross: string; platformMargin: string; gatewayFee: string; yardAmount: string }) =>
  [value.gross, value.platformMargin, value.gatewayFee, value.yardAmount];

const yardRule = {
  id: "regra", tenant_id: "org", yard_id: "patio", scope: "YARD", recipient_id: "recebedor",
  percentage: 12.5, status: "ACTIVE", version: 1, effective_from: since,
};
const itemRule = {
  ...yardRule, id: "regra-item", scope: "YARD_ITEM", yard_price_sheet_id: "tabela",
  price_sheet_item_id: "item", percentage: 25,
};
const confirmed = { status: "ACTIVE", account_confirmed_at: since, payment_account_ref: "fixture-account" };
const tariff = {
  payment_method: "pix", card_region: "not_applicable", installment_count: 0,
  fixed_fee_cents: 251, percentage_rate_micros: 1000000, effective_from: since,
};

function fixture(rate: number) {
  const tx = {
    $executeRaw: async () => 0,
    yard: { findFirst: async () => ({ id: "patio", active: true }) },
    payoutRule: {
      findFirst: async () => yardRule,
      findMany: async () => [{ ...yardRule }, { ...itemRule }],
    },
    payoutRecipient: {
      findFirst: async () => ({ id: "recebedor", ...confirmed }),
      findMany: async () => [
        { kind: "ORGANIZATION", id: "gestor", ...confirmed },
        { kind: "PLATFORM", id: "plataforma", account_confirmed_at: null, payment_account_ref: null },
      ],
    },
    billingProviderTariff: { findFirst: async () => tariff },
    tenantPayoutSetting: { findMany: async () => [{ id: "tributos", invoice_tax_rate: 5.03, municipal_tax_rate: 2.17, valid_from: since, valid_to: null }] },
    yardPayoutTaxSetting: { findMany: async () => [] },
    platformPayoutShareRate: { findMany: async () => [{ id: "margem", version: 1, rate_percent: rate, effective_from: since, effective_to: null, contract_approved_at: since }] },
  };
  const prisma = { $transaction: async (work: (value: typeof tx) => Promise<unknown>) => work(tx) };
  return { tx, repo: new RlsPrismaPayoutRepository(prisma as never) };
}

for (const rate of [3.12, 0]) {
  test(`J3-PIX-REAL: exemplo igual ao checkout Pix com margem configurada de ${rate}%`, async (t) => {
    const { tx, repo } = fixture(rate);
    const atCheckout = await Reflect.apply(ImpoundPaymentService.prototype["buildLedger"], {}, [
      createPrismaImpoundLedgerInputs(tx as never),
      "pix",
      { tenantId: "org", processId: "process", yardId: "patio", serviceDueCents: 10000, intentId: "intent", at },
    ]) as { ledger: ReturnType<typeof buildLedgerSnapshot> };
    const { ledger } = atCheckout;
    const yardPart = ledger.parts.find((part) => part.kind === "YARD");
    assert.ok(yardPart);
    const checkout = [ledger.amountCents, ledger.platformMarginCents, ledger.providerFeeCents, yardPart.amountCents].map(normalized);
    const rule = await repo.getActiveRule({ tenantId: "org", yardId: "patio", scope: "YARD" });
    assert.ok(rule);
    const shown = await repo.readRuleExample(rule, at);
    assert.ok(shown);
    t.diagnostic(JSON.stringify({ exemplo: view(shown), checkout }));
    assert.deepEqual(view(shown), checkout, "total, margem, tarifa e pátio");
  });
}
