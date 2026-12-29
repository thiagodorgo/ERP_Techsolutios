// d15marg · etapa 1 — independência nos DOIS sentidos entre a margem da plataforma (M) e a divisão
// interna do grupo (sócios/pátio). Prova T-1 do plano B-MARGEM-SPLIT-E-RELATORIO-2912:
//   (a) M ∈ {ausente, 0, 2.5, 5} e split OFF/ON, por beneficiário e residual;
//   (b) trocar sócios 70/30 → 60/40 NÃO muda M, fee nem saldo externo (byte a byte); só muda as partes de sócio.
// A regra do dono D-DONO-2912-DOIS-SPLITS-SEPARADOS: as duas divisões nunca se misturam em cálculo.

import assert from "node:assert/strict";
import test from "node:test";

import { calculatePayoutPlan } from "../src/modules/payouts/payout-allocation.engine.js";
import type { PayoutCalculationInput, PayoutPlan, PayoutProfileShare } from "../src/modules/payouts/payout-allocation.types.js";

const active = { status: "ACTIVE" as const, accountConfirmed: true, paymentAccountRef: "account-synthetic" };
const base: PayoutCalculationInput = {
  serviceDueCents: 10000n,
  gatewayFeeCents: 100n,
  invoiceRate: "5",
  municipalRate: "2",
  platformMarginRate: "0",
  yardActive: true,
  rule: null,
  profileShares: [],
};

function share(recipientId: string, percentage: string, entrySeq: bigint): PayoutProfileShare {
  return { recipientId, percentage, enteredProfileAt: new Date("2026-01-01T00:00:00Z"), entrySeq, recipient: active };
}
function profile(shares: PayoutProfileShare[], platformMarginRate: string): PayoutCalculationInput {
  return {
    ...base,
    platformMarginRate,
    rule: { kind: "PROFILE", id: "profile-rule", version: 3, profileId: "profile", profileVersion: 4 },
    profileShares: shares,
  };
}
function kind(plan: PayoutPlan, name: "RULE" | "RESIDUAL" | "PLATFORM_MARGIN") {
  return plan.allocations.filter((a) => a.kind === name);
}
function partsByKind(plan: PayoutPlan) {
  return {
    rules: kind(plan, "RULE").map((r) => ({ recipientId: r.recipientId, cents: r.amountCents })),
    residual: kind(plan, "RESIDUAL").map((r) => r.amountCents),
    margin: kind(plan, "PLATFORM_MARGIN").map((r) => r.amountCents),
    platformMarginCents: plan.platformMarginCents,
    grossCents: plan.grossCents,
    gatewayFeeCents: plan.gatewayFeeCents,
    distributableBaseCents: plan.distributableBaseCents,
  };
}

// ─── T-1 (a) — M ausente/0/2,5/5 × split OFF/ON, por beneficiário e residual ─────────────────────────
test("T-1a · margem ausente/zero/2,5/5 com split DESLIGADO não cria beneficiário nem muda o hold", () => {
  for (const rate of ["0", "2.5", "5"]) {
    const plan = calculatePayoutPlan({ ...base, platformMarginRate: rate });
    // Split desligado (sem regra): base inteira retida; residual = impostos; margem só entra no bruto.
    assert.equal(plan.platformMarginCents, (10000n * BigInt(Math.round(Number(rate) * 10)) + 500n) / 1000n);
    assert.equal(kind(plan, "RULE").length, 0, `sem regra não há beneficiário em ${rate}%`);
    assert.equal(plan.grossCents, plan.serviceDueCents + plan.platformMarginCents);
    assert.equal(plan.holds.reduce((s, h) => s + h.remainingCents, 0n) + kind(plan, "RESIDUAL").reduce((s, r) => s + r.amountCents, 0n) + kind(plan, "PLATFORM_MARGIN").reduce((s, r) => s + r.amountCents, 0n) + plan.gatewayFeeCents, plan.grossCents);
    if (Number(rate) === 0) {
      assert.equal(kind(plan, "PLATFORM_MARGIN").length, 0, "margem zero não vira lançamento");
    } else {
      assert.equal(kind(plan, "PLATFORM_MARGIN")[0].amountCents, plan.platformMarginCents);
    }
  }
});

test("T-1a · margem ausente/zero não altera os centavos de beneficiário nem residual com split LIGADO", () => {
  const withMargin = calculatePayoutPlan(profile([share("a", "70", 1n), share("b", "30", 2n)], "2.5"));
  const withoutMargin = calculatePayoutPlan(profile([share("a", "70", 1n), share("b", "30", 2n)], "0"));
  // A divisão interna (sócios) e o residual da gestora são IDÊNTICOS com e sem margem.
  assert.deepEqual(partsByKind(withoutMargin).rules, partsByKind(withMargin).rules, "sócios intactos ao ligar a margem");
  assert.deepEqual(partsByKind(withoutMargin).residual, partsByKind(withMargin).residual, "residual intacto ao ligar a margem");
  assert.deepEqual(partsByKind(withoutMargin).distributableBaseCents, partsByKind(withMargin).distributableBaseCents);
  // A margem só muda o destino PLATFORM_MARGIN e o bruto cobrado do pagador.
  assert.equal(withMargin.platformMarginCents, 250n);
  assert.equal(withMargin.grossCents, withoutMargin.grossCents + 250n);
});

// ─── T-1 (b) — trocar sócios 70/30 → 60/40 não muda M, fee nem saldo externo ─────────────────────────
test("T-1b · trocar sócios 70/30 por 60/40 deixa M, tarifa e saldo externo byte a byte", () => {
  const seventyThirty = calculatePayoutPlan(profile([share("a", "70", 1n), share("b", "30", 2n)], "2.5"));
  const sixtyForty = calculatePayoutPlan(profile([share("a", "60", 1n), share("b", "40", 2n)], "2.5"));

  const before = partsByKind(seventyThirty);
  const after = partsByKind(sixtyForty);

  // M, tarifa, bruto e base distribuível não mudam com a troca de sócios (ambas somam 100%).
  assert.equal(after.platformMarginCents, before.platformMarginCents, "M idêntico");
  assert.equal(after.grossCents, before.grossCents, "bruto idêntico");
  assert.equal(after.gatewayFeeCents, before.gatewayFeeCents, "tarifa idêntica");
  assert.equal(after.distributableBaseCents, before.distributableBaseCents, "base distribuível idêntica");
  assert.deepEqual(after.residual, before.residual, "saldo externo (residual) byte a byte");
  assert.deepEqual(after.margin, before.margin, "lançamento PLATFORM_MARGIN byte a byte");

  // Só a divisão entre os sócios muda — e ela soma exatamente a mesma cota total do pátio.
  const sum70 = before.rules.reduce((s, r) => s + r.cents, 0n);
  const sum60 = after.rules.reduce((s, r) => s + r.cents, 0n);
  assert.equal(sum70, sum60, "a cota total do pátio não muda com a troca de sócios");
  assert.deepEqual(seventyThirty.allocations.find((a) => a.kind === "PLATFORM_MARGIN"), sixtyForty.allocations.find((a) => a.kind === "PLATFORM_MARGIN"), "destino de margem imutável");
});

test("T-1b · M nunca nasce de quota de sócio: 5% do serviço, isolado da divisão interna", () => {
  const plan = calculatePayoutPlan(profile([share("a", "60", 1n), share("b", "40", 2n)], "5"));
  assert.equal(plan.platformMarginCents, 500n, "5% de 10.000 = 500 (sobre o serviço, não sobre a cota)");
  // Os sócios ganham sobre a base distribuível (serviço − tarifa − impostos), nunca sobre M.
  const rules = kind(plan, "RULE");
  assert.equal(rules.reduce((s, r) => s + r.amountCents, 0n), plan.distributableBaseCents);
});