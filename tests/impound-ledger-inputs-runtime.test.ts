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
    platformPayoutShareRate: { findMany: async () => [{ id: "margin", status: "ACTIVE", version: 1,
      rate_percent: { toFixed: () => "1.000000" }, effective_from: at, effective_to: null, contract_approved_at: at }] },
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
        // D-DONO-3012-CARTAO-A-VISTA: cartão só à vista (doméstico, 1 parcela); pix mantém dimensão direta.
        const card = query.where.payment_method === "credit_card";
        assert.deepEqual(query.where, { provider: "stripe", currency: "BRL",
          payment_method: card ? "credit_card" : "pix",
          card_region: card ? "domestic" : "not_applicable",
          installment_count: card ? 1 : 0, effective_from: { lte: at } });
        return { id: "tariff", payment_method: card ? "credit_card" : "pix",
          card_region: card ? "domestic" : "not_applicable", installment_count: card ? 1 : 0,
          fixed_fee_cents: 250, percentage_rate_micros: 0, effective_from: at, created_at: at, created_by: null };
      },
    },
  } as unknown as Prisma.TransactionClient;
  const port = createPrismaImpoundLedgerInputs(client);
  const result = await port.resolve(request);
  assert.ok(result.ok && result.payout, JSON.stringify(result.ok ? { ok: result.ok } : result));
  assert.equal(tariffReads, 1);
  // D-DONO-3012-CARTAO-A-VISTA: o cartão à vista (doméstico, 1 parcela) resolve pela tarifa vigente;
  // a recusa inteira do cartão caiu com a decisão do dono de 30/12 11:42.
  const card = await port.resolve({ ...request, method: "credit_card" });
  assert.ok(card.ok, JSON.stringify(card.ok ? { ok: true } : card));
  assert.equal(tariffReads, 2);
  assert.equal(result.payout.plan.gatewayFeeCents, 0n);
  assert.equal(result.payout.plan.platformMarginCents, 100n);
  assert.equal(result.payout.plan.grossCents, 10_100n);
  assert.equal(result.payout.plan.holds[0]?.amountCents, 8_000n);
  const charge = buildLedgerSnapshot({
    ...result.value, tenantId: "org", intentId: "intent", operation: "charge:pix", createdBy: null,
  });
  assert.deepEqual([charge.amountCents, charge.providerFeeCents, charge.platformMarginCents], [10_250, 250, 0]);
  assert.deepEqual(charge.parts.map(part => [part.kind, part.amountCents]), [
    ["YARD", 8_000], ["MANAGER", 2_000],
  ]);
});

type Account = { confirmed?: boolean; tenantId?: string; yardId?: string; kind?: string };
const AT = new Date("2026-12-29T08:00:00Z");
const accountRow = (id: string, options: Account = {}) => ({
  id, tenant_id: options.tenantId ?? "org", yard_id: options.yardId ?? "yard", kind: options.kind ?? "YARD", status: "ACTIVE",
  payment_account_ref: options.confirmed === false ? null : `${id}-account`, account_confirmed_at: options.confirmed === false ? null : AT,
});

/** Composição real (porta Prisma + motor + livro da cobrança); só as leituras do banco são de mentira. */
async function compose(input: {
  taxRate?: number;
  margins?: { id: string; percentage: number; effective_from: Date; effective_to: Date | null; contract_approved_at: Date | null }[];
  direct?: { percentage: string; recipient?: Account | null };
  yardPercentage?: string;
  shares?: { id: string; percentage: string; account?: Account }[];
  destinations?: ReturnType<typeof accountRow>[];
}) {
  const decimal = (value: string) => ({ toFixed: (digits: number) => Number(value).toFixed(digits), toString: () => value });
  const rule = input.direct || input.shares ? [{
    id: "rule", tenant_id: "org", yard_id: "yard", scope: "YARD", status: "ACTIVE", version: 3, reason: "r",
    profile_id: input.shares ? "profile" : null, recipient_id: input.direct ? "direct" : null,
    percentage: input.direct ? decimal(input.direct.percentage) : null,
    yard_percentage: input.yardPercentage === undefined ? null : decimal(input.yardPercentage), effective_from: AT, effective_to: null,
    created_by: "u", updated_by: "u", created_at: AT, updated_at: AT,
  }] : [];
  const client = {
    yard: { findFirst: async () => ({ active: true }) },
    payoutRule: { findMany: async () => rule },
    tenantPayoutSetting: { findMany: async () => [{ id: "tax", invoice_tax_rate: input.taxRate ?? 20, municipal_tax_rate: 0, valid_from: AT, valid_to: null }] },
    yardPayoutTaxSetting: { findMany: async () => [] },
    platformPayoutShareRate: { findMany: async () => (input.margins ?? [{ id: "margin", percentage: 1,
      effective_from: AT, effective_to: null, contract_approved_at: AT }]).map(row => ({
        id: row.id, status: "ACTIVE", version: 1, rate_percent: decimal(String(row.percentage)),
        effective_from: row.effective_from, effective_to: row.effective_to, contract_approved_at: row.contract_approved_at,
      })) },
    payoutRecipient: {
      findMany: async () => input.destinations ?? [
        { ...accountRow("manager"), kind: "ORGANIZATION" }, { ...accountRow("platform", { confirmed: false }), kind: "PLATFORM" },
      ],
      findFirst: async (query: { where: unknown }) => {
        assert.deepEqual(query.where, { tenant_id: "org", yard_id: "yard", id: "direct", kind: "YARD" });
        return input.direct?.recipient === null ? null : accountRow("direct", input.direct?.recipient);
      },
    },
    yardPayoutProfile: { findFirst: async (query: { where: unknown }) => {
      assert.deepEqual(query.where, { tenant_id: "org", yard_id: "yard", id: "profile", receipt_mode: "PLATFORM_ACCOUNT", version: { gt: 0 } });
      return { id: "profile", version: 2, shares: (input.shares ?? []).map((share, index) => ({
        recipient_id: share.id, percentage: decimal(share.percentage), entered_profile_at: AT, entry_seq: index + 1,
        recipient: accountRow(share.id, share.account),
      })) };
    } },
    billingProviderTariff: { findFirst: async () => ({ id: "tariff", payment_method: "pix", card_region: "not_applicable", installment_count: 0,
      fixed_fee_cents: 250, percentage_rate_micros: 0, effective_from: AT, created_at: AT, created_by: null }) },
  } as unknown as Prisma.TransactionClient;
  const result = await createPrismaImpoundLedgerInputs(client).resolve({
    tenantId: "org", processId: "process", yardId: "yard", serviceDueCents: 10_000, method: "pix", at: AT,
  } as never);
  if (!result.ok) return { reason: result.reason };
  const ledger = buildLedgerSnapshot({ ...result.value, tenantId: "org", intentId: "intent", operation: "charge:pix", createdBy: null });
  const { allocations, holds } = result.payout!.plan;
  return {
    rule: result.payout!.rule,
    allocations: allocations.map((part) => [part.kind, part.recipientId ?? null, part.amountCents]),
    holds: holds.map((hold) => [hold.dueRecipientId, hold.amountCents, hold.reason]),
    ledger: ledger.parts.map((part) => [part.kind, part.amountCents]),
    charged: ledger.amountCents,
  };
}

test("T-02B-DIRETA · regra direta leva 60% da base ao pátio; sem divisão o livro da cobrança não leva a margem", async () => {
  assert.deepEqual(await compose({ direct: { percentage: "60" } }), {
    rule: { id: "rule", profileId: undefined },
    allocations: [["RULE", "direct", 4_800n], ["RESIDUAL", null, 5_200n], ["PLATFORM_MARGIN", null, 100n]],
    holds: [],
    ledger: [["YARD", 4_800], ["MANAGER", 5_200]],
    charged: 10_250,
  });
  const waiting = await compose({ direct: { percentage: "60", recipient: { confirmed: false } } });
  assert.deepEqual([waiting.allocations, waiting.holds, waiting.ledger], [
    [["RESIDUAL", null, 2_000n], ["PLATFORM_MARGIN", null, 100n]],
    [["direct", 8_000n, "PENDING_ACCOUNT"]],
    [["YARD", 8_000], ["MANAGER", 2_000]],
  ], "sem conta confirmada, a base inteira fica retida em nome do pátio");
});

test("T-MARGEM-FONTE · cobrança distingue zero explícito (sem aprovação) de margem indisponível", async () => {
  // Fonte única: platform_payout_share_rates. 0% explícito vale sem contrato aprovado; >0% sem aprovação não vale.
  const zero = { id: "zero", percentage: 0, effective_from: AT, effective_to: null, contract_approved_at: null };
  const future = { ...zero, id: "future", percentage: 10, effective_from: new Date(AT.getTime() + 1) };
  const expired = { ...zero, id: "expired", percentage: 9, effective_from: new Date(AT.getTime() - 1), effective_to: AT };
  const unapproved = { ...zero, id: "unapproved", percentage: 8, contract_approved_at: null };
  const unavailable = [future, expired, unapproved];
  assert.deepEqual(await compose({ margins: [] }), { reason: "platform_margin_not_configured" });
  assert.deepEqual(await compose({ margins: unavailable }), { reason: "platform_margin_not_configured" });
  assert.deepEqual(await compose({ margins: [zero, { ...zero, id: "overlap" }] }), { reason: "platform_margin_ambiguous" });
  const approved = await compose({ margins: [...unavailable, zero] });
  assert.deepEqual([approved.ledger, approved.charged], [[["YARD", 8_000], ["MANAGER", 2_000]], 10_250]);
  // O zero explícito ativo (sem aprovação) é margem 0, não ausência de regra.
  assert.deepEqual(await compose({ margins: [zero] }), {
    rule: null,
    allocations: [["RESIDUAL", null, 2_000n]],
    holds: [[null, 8_000n, "NO_RULE"]],
    ledger: [["YARD", 8_000], ["MANAGER", 2_000]],
    charged: 10_250,
  });
});

test("T-02B-EXTREMOS · pátio 100% e gestora 100% fecham o total sem criar centavo", async () => {
  const all = await compose({ taxRate: 0, direct: { percentage: "100" } });
  assert.deepEqual([all.allocations, all.charged], [
    [["RULE", "direct", 10_000n], ["RESIDUAL", null, 0n], ["PLATFORM_MARGIN", null, 100n]], 10_250,
  ]);
  const none = await compose({ taxRate: 0, direct: { percentage: "0" } });
  assert.deepEqual([none.allocations, none.holds, none.charged], [
    [["RULE", "direct", 0n], ["RESIDUAL", null, 10_000n], ["PLATFORM_MARGIN", null, 100n]], [], 10_250,
  ], "0% confirmado é regra, não ausência de regra");
});

test("T-02B-PERFIL · o perfil divide por recebedor; a parte sem conta fica retida só para o dono dela", async () => {
  assert.deepEqual(await compose({ shares: [{ id: "a", percentage: "60" }, { id: "b", percentage: "40", account: { confirmed: false } }] }), {
    rule: { id: "rule", profileId: "profile" },
    allocations: [["RULE", "a", 4_800n], ["RESIDUAL", null, 2_000n], ["PLATFORM_MARGIN", null, 100n]],
    holds: [["b", 3_200n, "PENDING_ACCOUNT"]],
    ledger: [["YARD", 8_000], ["MANAGER", 2_000]],
    charged: 10_250,
  });
  assert.deepEqual(await compose({ shares: [{ id: "a", percentage: "60" }, { id: "b", percentage: "39.999999" }] }),
    { reason: "payout_profile_shares_not_100" }, "perfil que não soma 100% recusa");
});

test("T-02B-DESTINO · recebedor de outra organização, de outro pátio ou que não é pátio recusa antes da cobrança", async () => {
  for (const account of [{ tenantId: "outra" }, { yardId: "outro" }, { kind: "ORGANIZATION" }] satisfies Account[]) {
    assert.deepEqual(await compose({ shares: [{ id: "a", percentage: "100", account }] }), { reason: "recipient_resolution_failed" }, JSON.stringify(account));
  }
  assert.deepEqual(await compose({ direct: { percentage: "60", recipient: null } }), { reason: "recipient_resolution_failed" });
  const manager = { ...accountRow("manager"), kind: "ORGANIZATION" };
  const platform = { ...accountRow("platform", { confirmed: false }), kind: "PLATFORM" };
  assert.deepEqual(await compose({ destinations: [platform] }), { reason: "recipient_resolution_failed" }, "sem conta da gestora");
  assert.deepEqual(await compose({ destinations: [{ ...manager, account_confirmed_at: null }, platform] }), { reason: "recipient_resolution_failed" });
  assert.deepEqual(await compose({ destinations: [manager] }), { reason: "recipient_resolution_failed" }, "margem sem destino da plataforma");
});

test("T-D15SOC-SPLIT: 80% do patio, socios 60/40, residual e margem separada", async () => {
  const shares = [{ id: "owner-as-partner", percentage: "60" }, { id: "partner", percentage: "40" }];
  const current = await compose({ taxRate: 5, yardPercentage: "80", shares });
  assert.deepEqual(current, {
    rule: { id: "rule", profileId: "profile" },
    allocations: [["RULE", "owner-as-partner", 4_560n], ["RULE", "partner", 3_040n], ["RESIDUAL", null, 2_400n], ["PLATFORM_MARGIN", null, 100n]],
    holds: [],
    // D-DONO-2912-TAXA-DA-PLATAFORMA-SO-PELO-STRIPE: sem divisão, o pagador não paga a margem.
    ledger: [["YARD", 7_600], ["MANAGER", 2_400]],
    charged: 10_250,
  });
  const legacy = await compose({ taxRate: 5, shares });
  assert.deepEqual(legacy.allocations, [["RULE", "owner-as-partner", 5_700n], ["RULE", "partner", 3_800n], ["RESIDUAL", null, 500n], ["PLATFORM_MARGIN", null, 100n]]);
  const zero = await compose({ taxRate: 5, yardPercentage: "0", shares });
  assert.deepEqual(zero.allocations, [["RESIDUAL", null, 10_000n], ["PLATFORM_MARGIN", null, 100n]]);
  assert.deepEqual(zero.ledger, [["MANAGER", 10_000]]);
});
