import assert from "node:assert/strict";
import test from "node:test";

import { calculatePayoutPlan } from "../src/modules/payouts/payout-allocation.engine.js";
import type { PayoutCalculationInput, PayoutPlan, PayoutProfileShare } from "../src/modules/payouts/payout-allocation.types.js";
import { resolvePlatformMarginSnapshot } from "../src/modules/payouts/payout-platform-margin.service.js";
import { resolvePayoutTaxSnapshot } from "../src/modules/payouts/payout-tax-setting.service.js";
import { ZERO_PAYOUT_TAX_SNAPSHOT, type TenantPayoutTaxSetting, type YardPayoutTaxSetting } from "../src/modules/payouts/payout-tax-setting.types.js";
import { PayoutError } from "../src/modules/payouts/payout.types.js";

const active = { status: "ACTIVE" as const, accountConfirmed: true, paymentAccountRef: "account-synthetic" };
const pending = { status: "PENDING_ACCOUNT" as const, accountConfirmed: false, paymentAccountRef: "account-synthetic-pending" };
const base: PayoutCalculationInput = {
  serviceDueCents: 10000n,
  gatewayFeeCents: 100n,
  invoiceRate: "5",
  municipalRate: "2",
  platformMarginRate: "0",
  yardActive: true,
  rule: { kind: "DIRECT", id: "rule", version: 1, recipientId: "yard", percentage: "80", recipient: active },
  profileShares: [],
};

function share(recipientId: string, percentage: string, entrySeq: bigint, recipient = active): PayoutProfileShare {
  return { recipientId, percentage, enteredProfileAt: new Date("2026-01-01T00:00:00Z"), entrySeq, recipient };
}
function profile(shares: PayoutProfileShare[]): PayoutCalculationInput {
  return { ...base, rule: { kind: "PROFILE", id: "profile-rule", version: 3, profileId: "profile", profileVersion: 4 }, profileShares: shares };
}
function kind(plan: PayoutPlan, name: "RULE" | "RESIDUAL" | "PLATFORM_MARGIN") {
  return plan.allocations.filter((a) => a.kind === name);
}
function balanced(plan: PayoutPlan) {
  assert.equal(plan.status, "CALCULATED");
  for (const allocation of plan.allocations) assert.equal(allocation.status, "CALCULATED");
  assert.equal(plan.allocations.reduce((s, a) => s + a.amountCents, 0n) + plan.holds.reduce((s, h) => s + h.remainingCents, 0n) + plan.gatewayFeeCents, plan.grossCents);
  for (const a of plan.allocations) assert.ok(a.amountCents >= 0n);
  for (const h of plan.holds) assert.ok(h.amountCents >= 0n && h.remainingCents === h.amountCents);
}

test("T-01 · 1000 planos preservam soma, não-negatividade e half-up", () => {
  for (let i = 0n; i < 1000n; i++) {
    const due = 100n + i;
    const plan = calculatePayoutPlan({ ...base, serviceDueCents: due, gatewayFeeCents: i % 10n, invoiceRate: "5", municipalRate: "2", platformMarginRate: "2.5" });
    assert.equal(plan.invoiceTaxCents, (due * 5n + 50n) / 100n);
    assert.equal(plan.municipalTaxCents, (due * 2n + 50n) / 100n);
    assert.equal(plan.platformMarginCents, (due * 25n + 500n) / 1000n);
    assert.equal(kind(plan, "RULE")[0].amountCents, (plan.distributableBaseCents * 80n + 50n) / 100n);
    balanced(plan);
  }
});

test("T-01-F · base negativa e entradas fora da faixa falham fechadas", () => {
  assert.throws(() => calculatePayoutPlan({ ...base, serviceDueCents: 100n, gatewayFeeCents: 94n }), /negative_base/);
  assert.throws(() => calculatePayoutPlan({ ...base, serviceDueCents: -1n }));
  assert.throws(() => calculatePayoutPlan({ ...base, gatewayFeeCents: -1n }));
  assert.throws(() => calculatePayoutPlan({ ...base, invoiceRate: "101" }));
  assert.throws(() => calculatePayoutPlan({ ...base, platformMarginRate: "1.0000001" }));
});

test("T-02 · exemplos ACTIVE, zero, ausente e conta pendente não se confundem", () => {
  const zero = calculatePayoutPlan({ ...base, rule: { kind: "DIRECT", id: "rule", version: 1, recipientId: "yard", percentage: "0", recipient: active } });
  assert.equal(kind(zero, "RULE").length, 1);
  assert.equal(kind(zero, "RULE")[0].amountCents, 0n);
  assert.equal(kind(zero, "RESIDUAL")[0].amountCents, 9900n);
  assert.equal(zero.holds.length, 0);
  const absent = calculatePayoutPlan({ ...base, rule: null });
  const ineligible = calculatePayoutPlan({ ...base, rule: { kind: "DIRECT", id: "rule", version: 1, recipientId: "yard", percentage: "80", recipient: pending } });
  for (const plan of [absent, ineligible]) {
    assert.equal(kind(plan, "RULE").length, 0);
    assert.equal(plan.holds[0].amountCents, 9200n);
    assert.equal(kind(plan, "RESIDUAL")[0].amountCents, 700n);
    balanced(plan);
  }
  assert.equal(ineligible.holds[0].reason, "PENDING_ACCOUNT");
  const missingAccount = calculatePayoutPlan({ ...base, rule: { kind: "DIRECT", id: "rule", version: 1, recipientId: "yard", percentage: "80", recipient: { status: "ACTIVE", accountConfirmed: true } } });
  assert.equal(missingAccount.holds[0].amountCents, 9200n);
  assert.equal(missingAccount.holds[0].reason, "PENDING_ACCOUNT");
  balanced(missingAccount);
});

test("T-03 · tarifa e impostos aparecem uma vez e impostos permanecem no residual", () => {
  const plan = calculatePayoutPlan(base);
  assert.equal(plan.invoiceTaxCents, 500n);
  assert.equal(plan.municipalTaxCents, 200n);
  assert.equal(plan.distributableBaseCents, 9200n);
  assert.equal(kind(plan, "RULE")[0].amountCents, 7360n);
  assert.equal(kind(plan, "RESIDUAL")[0].amountCents, 2540n);
  balanced(plan);
});

const tenantSetting = (id: string, invoiceTaxRate: string, municipalTaxRate: string, validFrom: string, validTo: string | null): TenantPayoutTaxSetting => ({ id, invoiceTaxRate, municipalTaxRate, validFrom: new Date(validFrom), validTo: validTo === null ? null : new Date(validTo) });
const yardSetting = (id: string, municipalTaxRate: string, validFrom: string, validTo: string | null): YardPayoutTaxSetting => ({ id, municipalTaxRate, validFrom: new Date(validFrom), validTo: validTo === null ? null : new Date(validTo) });
function assertAmbiguous(fn: () => unknown): void {
  assert.throws(fn, (err: unknown) => err instanceof PayoutError && err.statusCode === 409 && err.reason === "payout_tax_setting_ambiguous");
}

test("T-05 · tributo zero/vigência: ausência, zero explícito, limites, override só municipal, empate e passagem ao motor", () => {
  const business = new Date("2026-06-15T00:00:00Z");

  // Ausência total e ausência eficaz (vigência expirada ou futura) devolvem o mesmo snapshot ZERO, sem exceção.
  assert.equal(resolvePayoutTaxSnapshot([], [], business), ZERO_PAYOUT_TAX_SNAPSHOT);
  const expired = tenantSetting("t-expired", "5", "2", "2026-01-01T00:00:00Z", "2026-06-01T00:00:00Z");
  const future = tenantSetting("t-future", "5", "2", "2026-07-01T00:00:00Z", null);
  const futureYard = yardSetting("y-future", "3.5", "2026-07-01T00:00:00Z", null);
  assert.equal(resolvePayoutTaxSnapshot([expired, future], [futureYard], business), ZERO_PAYOUT_TAX_SNAPSHOT);
  assert.deepEqual(ZERO_PAYOUT_TAX_SNAPSHOT, { invoiceRate: "0.000000", municipalRate: "0.000000", invoiceSettingId: null, municipalSettingId: null });

  // Zero explícito: vigência 0/0 é configuração e preserva a procedência; não se confunde com ausência.
  const zeroSetting = tenantSetting("t-zero", "0", "0", "2026-01-01T00:00:00Z", null);
  assert.deepEqual(resolvePayoutTaxSnapshot([zeroSetting], [], business), { invoiceRate: "0.000000", municipalRate: "0.000000", invoiceSettingId: "t-zero", municipalSettingId: "t-zero" });

  // Limites de vigência [validFrom, validTo): início inclusivo, fim exclusivo; passagem entre vigências seguidas sem ambiguidade; antes do início = ausência.
  const first = tenantSetting("t-first", "4", "2", "2026-01-01T00:00:00Z", "2026-07-01T00:00:00Z");
  const second = tenantSetting("t-second", "6", "3", "2026-07-01T00:00:00Z", null);
  assert.equal(resolvePayoutTaxSnapshot([first, second], [], new Date("2025-12-31T23:59:59Z")), ZERO_PAYOUT_TAX_SNAPSHOT);
  assert.deepEqual(resolvePayoutTaxSnapshot([first, second], [], new Date("2026-01-01T00:00:00Z")), { invoiceRate: "4.000000", municipalRate: "2.000000", invoiceSettingId: "t-first", municipalSettingId: "t-first" });
  assert.equal(resolvePayoutTaxSnapshot([first, second], [], new Date("2026-06-30T23:59:59Z")).invoiceSettingId, "t-first");
  assert.deepEqual(resolvePayoutTaxSnapshot([first, second], [], new Date("2026-07-01T00:00:00Z")), { invoiceRate: "6.000000", municipalRate: "3.000000", invoiceSettingId: "t-second", municipalSettingId: "t-second" });

  // Override só municipal: mantém o invoice da organização e troca apenas o municipal pela vigência do pátio.
  const org = tenantSetting("t-org", "5", "2", "2026-01-01T00:00:00Z", null);
  const yardOverride = yardSetting("y-override", "3.5", "2026-03-01T00:00:00Z", null);
  const overridden = resolvePayoutTaxSnapshot([org], [yardOverride], business);
  assert.deepEqual(overridden, { invoiceRate: "5.000000", municipalRate: "3.500000", invoiceSettingId: "t-org", municipalSettingId: "y-override" });
  // Override do pátio expirado na data: o municipal volta para a organização.
  const lapsedYard = yardSetting("y-lapsed", "3.5", "2026-03-01T00:00:00Z", "2026-06-01T00:00:00Z");
  assert.deepEqual(resolvePayoutTaxSnapshot([org], [lapsedYard], business), { invoiceRate: "5.000000", municipalRate: "2.000000", invoiceSettingId: "t-org", municipalSettingId: "t-org" });
  // Só vigência do pátio (municipal pode ser cadastrado pelo pátio, EM-M05): invoice zero por ausência, municipal do pátio.
  assert.deepEqual(resolvePayoutTaxSnapshot([], [yardOverride], business), { invoiceRate: "0.000000", municipalRate: "3.500000", invoiceSettingId: null, municipalSettingId: "y-override" });

  // Empate: mais de uma candidata eficaz no nível vencedor é recusa payout_tax_setting_ambiguous antes de qualquer escrita.
  const overlapA = tenantSetting("t-a", "4", "2", "2026-01-01T00:00:00Z", "2026-08-01T00:00:00Z");
  const overlapB = tenantSetting("t-b", "5", "2", "2026-06-01T00:00:00Z", null);
  assertAmbiguous(() => resolvePayoutTaxSnapshot([overlapA, overlapB], [], business));
  const yardA = yardSetting("y-a", "3", "2026-01-01T00:00:00Z", "2026-08-01T00:00:00Z");
  const yardB = yardSetting("y-b", "4", "2026-06-01T00:00:00Z", null);
  assertAmbiguous(() => resolvePayoutTaxSnapshot([org], [yardA, yardB], business));
  assertAmbiguous(() => resolvePayoutTaxSnapshot([], [yardA, yardB], business));

  // Passagem das taxas ao motor real: o snapshot alimenta invoiceRate/municipalRate de PayoutCalculationInput (engine.ts:18-19).
  const plan = calculatePayoutPlan({ ...base, invoiceRate: overridden.invoiceRate, municipalRate: overridden.municipalRate });
  assert.equal(plan.invoiceTaxCents, 500n);
  assert.equal(plan.municipalTaxCents, 350n);
  assert.equal(plan.distributableBaseCents, 9050n);
  assert.equal(kind(plan, "RULE")[0].amountCents, 7240n);
  assert.equal(kind(plan, "RESIDUAL")[0].amountCents, 2660n);
  balanced(plan);
  const zeroPlan = calculatePayoutPlan({ ...base, invoiceRate: ZERO_PAYOUT_TAX_SNAPSHOT.invoiceRate, municipalRate: ZERO_PAYOUT_TAX_SNAPSHOT.municipalRate });
  assert.equal(zeroPlan.invoiceTaxCents, 0n);
  assert.equal(zeroPlan.municipalTaxCents, 0n);
  assert.equal(zeroPlan.distributableBaseCents, 9900n);
  assert.equal(kind(zeroPlan, "RULE")[0].amountCents, 7920n);
  assert.equal(kind(zeroPlan, "RESIDUAL")[0].amountCents, 1980n);
  balanced(zeroPlan);
});

test("T-31 · margem não muda dinheiro de terceiros nem base tributária", () => {
  for (const rule of [base.rule, null]) {
    const without = calculatePayoutPlan({ ...base, rule });
    const withMargin = calculatePayoutPlan({ ...base, rule, platformMarginRate: "2.5" });
    assert.equal(without.grossCents, 10000n);
    assert.equal(withMargin.grossCents, 10250n);
    assert.equal(withMargin.platformMarginCents, 250n);
    assert.equal(kind(without, "PLATFORM_MARGIN").length, 0);
    assert.equal(kind(withMargin, "PLATFORM_MARGIN")[0].amountCents, 250n);
    for (const plan of [without, withMargin]) {
      assert.equal(plan.invoiceTaxCents, 500n);
      assert.equal(plan.municipalTaxCents, 200n);
      assert.equal(plan.distributableBaseCents, 9200n);
      assert.equal(kind(plan, "RESIDUAL")[0].amountCents, rule ? 2540n : 700n);
      if (rule) assert.equal(kind(plan, "RULE")[0].amountCents, 7360n);
      else assert.equal(plan.holds[0].amountCents, 9200n);
      balanced(plan);
    }
  }
});

test("T-32 · perfil 60/40 e desempate por maior parte, entrada e sequência", () => {
  const plan = calculatePayoutPlan(profile([share("a", "60", 1n), share("b", "40", 2n)]));
  assert.deepEqual(kind(plan, "RULE").map((a) => [a.recipientId, a.amountCents, a.rate, a.ruleId, a.ruleVersion, a.profileId, a.profileVersion]), [
    ["a", 5520n, "60", "profile-rule", 3, "profile", 4], ["b", 3680n, "40", "profile-rule", 3, "profile", 4],
  ]);
  assert.equal(kind(plan, "RESIDUAL")[0].amountCents, 700n);
  assert.equal(plan.holds.length, 0);
  balanced(plan);
  const rounding = calculatePayoutPlan({ ...profile([share("a", "33.333333", 1n), share("b", "33.333333", 2n), share("c", "33.333334", 3n)]), serviceDueCents: 100n, gatewayFeeCents: 0n, invoiceRate: "0", municipalRate: "0" });
  assert.deepEqual(kind(rounding, "RULE").map((a) => [a.recipientId, a.amountCents]), [["a", 33n], ["b", 33n], ["c", 34n]]);
  balanced(rounding);
  const tie = calculatePayoutPlan({ ...profile([share("a", "50", 2n), share("b", "50", 1n)]), serviceDueCents: 1n, gatewayFeeCents: 0n, invoiceRate: "0", municipalRate: "0" });
  assert.deepEqual(kind(tie, "RULE").map((a) => [a.recipientId, a.amountCents]), [["b", 1n]]);
});

test("T-33 · só a parte da conta inapta é retida", () => {
  const plan = calculatePayoutPlan(profile([share("a", "60", 1n), { ...share("b", "40", 2n), recipient: pending }]));
  assert.deepEqual(kind(plan, "RULE").map((a) => [a.recipientId, a.amountCents]), [["a", 5520n]]);
  assert.deepEqual(plan.holds.map((h) => [h.dueRecipientId, h.amountCents, h.remainingCents, h.reason, h.status]), [["b", 3680n, 3680n, "PENDING_ACCOUNT", "DUE"]]);
  assert.equal(kind(plan, "RESIDUAL")[0].amountCents, 700n);
  balanced(plan);
  const missingAccount = calculatePayoutPlan(profile([share("a", "60", 1n), { ...share("b", "40", 2n), recipient: { status: "ACTIVE", accountConfirmed: true } }]));
  assert.deepEqual(missingAccount.holds.map((h) => [h.dueRecipientId, h.amountCents, h.reason]), [["b", 3680n, "PENDING_ACCOUNT"]]);
  balanced(missingAccount);
});

test("T-34 · cobrança on-line de pátio de maquininha calcula regra ou hold normalmente", () => {
  const manualYard = { ...base, receiptMode: "CARD_MACHINE_MANUAL" };
  const direct = calculatePayoutPlan(manualYard);
  assert.equal(kind(direct, "RULE")[0].amountCents, 7360n);
  assert.equal(kind(direct, "RESIDUAL")[0].amountCents, 2540n);
  const absent = calculatePayoutPlan({ ...manualYard, rule: null });
  assert.equal(absent.holds[0].amountCents, 9200n);
  assert.equal(kind(absent, "RESIDUAL")[0].amountCents, 700n);
  balanced(direct); balanced(absent);
});

test("pátio inativo retém base integral também por sócio", () => {
  const direct = calculatePayoutPlan({ ...base, yardActive: false });
  assert.equal(kind(direct, "RULE").length, 0);
  assert.equal(direct.holds[0].reason, "YARD_INACTIVE");
  assert.equal(direct.holds[0].amountCents, 9200n);
  balanced(direct);
  const multiple = calculatePayoutPlan({ ...profile([share("a", "60", 1n), share("b", "40", 2n)]), yardActive: false });
  assert.equal(kind(multiple, "RULE").length, 0);
  assert.deepEqual(multiple.holds.map((h) => [h.dueRecipientId, h.amountCents, h.reason]), [["a", 5520n, "YARD_INACTIVE"], ["b", 3680n, "YARD_INACTIVE"]]);
  balanced(multiple);
});

test("conta direta confirmada sem referência deve gerar hold", () => {
  const plan = calculatePayoutPlan({ ...base, rule: { kind: "DIRECT", id: "rule", version: 1, recipientId: "yard", percentage: "80", recipient: { status: "ACTIVE", accountConfirmed: true } } });
  assert.equal(plan.holds[0].amountCents, 9200n);
  assert.equal(plan.holds[0].reason, "PENDING_ACCOUNT");
});

test("conta de sócio confirmada sem referência retém só sua parte", () => {
  const plan = calculatePayoutPlan(profile([share("a", "60", 1n), { ...share("b", "40", 2n), recipient: { status: "ACTIVE", accountConfirmed: true } }]));
  assert.deepEqual(plan.holds.map((h) => [h.dueRecipientId, h.amountCents, h.reason]), [["b", 3680n, "PENDING_ACCOUNT"]]);
  assert.equal(kind(plan, "RULE")[0].amountCents, 5520n);
});


test("regra direta zero com conta inapta retém a base integral", () => {
  const plan = calculatePayoutPlan({ ...base, rule: { kind: "DIRECT", id: "rule", version: 1, recipientId: "yard", percentage: "0", recipient: pending } });
  assert.deepEqual(kind(plan, "RULE"), []);
  assert.deepEqual(plan.holds.map((h) => [h.dueRecipientId, h.amountCents, h.remainingCents, h.reason, h.status]), [["yard", 9200n, 9200n, "PENDING_ACCOUNT", "DUE"]]);
  assert.equal(kind(plan, "RESIDUAL")[0].amountCents, 700n);
  balanced(plan);
});

const businessDateMargin = new Date("2026-02-01T00:00:00Z");
const margin = {
  id: "margin", version: 3, status: "ACTIVE" as const, percentage: "1.235",
  validFrom: businessDateMargin, validTo: new Date("2026-03-01T00:00:00Z"),
  contractApprovedAt: new Date("2026-01-01T00:00:00Z"),
};

test("margem contratual: ausência, DRAFT, ARCHIVED e aprovação ausente zeram a taxa", () => {
  const zero = { platformMarginRate: "0.000000", platformMarginRuleId: null, platformMarginRuleVersion: null };
  assert.deepEqual(resolvePlatformMarginSnapshot([], businessDateMargin), zero);
  for (const status of ["DRAFT", "ARCHIVED"] as const) {
    assert.deepEqual(resolvePlatformMarginSnapshot([{ ...margin, status }], businessDateMargin), zero);
  }
  assert.deepEqual(resolvePlatformMarginSnapshot([{ ...margin, contractApprovedAt: null }], businessDateMargin), zero);
});

test("margem contratual: início inclusivo, fim exclusivo e vigência aberta", () => {
  const snapshot = { platformMarginRate: "1.235000", platformMarginRuleId: "margin", platformMarginRuleVersion: 3 };
  assert.deepEqual(resolvePlatformMarginSnapshot([margin], businessDateMargin), snapshot);
  assert.equal(resolvePlatformMarginSnapshot([margin], new Date(margin.validFrom.getTime() - 1)).platformMarginRate, "0.000000");
  assert.equal(resolvePlatformMarginSnapshot([margin], margin.validTo).platformMarginRate, "0.000000");
  assert.deepEqual(resolvePlatformMarginSnapshot([{ ...margin, validTo: null }], margin.validTo), snapshot);
  assert.throws(() => resolvePlatformMarginSnapshot([], new Date(NaN)), { reason: "invalid_business_date" });
});

test("margem contratual: recusa duas elegíveis e ignora versão sem aprovação", () => {
  const next = { ...margin, id: "next", version: 4 };
  assert.throws(() => resolvePlatformMarginSnapshot([margin, next], businessDateMargin), { reason: "platform_margin_ambiguous" });
  assert.equal(resolvePlatformMarginSnapshot([{ ...margin, contractApprovedAt: null }, next], businessDateMargin).platformMarginRuleVersion, 4);
});

test("margem contratual: motor soma a margem ao bruto e preserva tributos, pátio e gestora", () => {
  const { platformMarginRate } = resolvePlatformMarginSnapshot([margin], businessDateMargin);
  const plan = calculatePayoutPlan({ ...base, platformMarginRate });
  assert.equal(plan.grossCents, 10124n);
  assert.equal(plan.platformMarginCents, 124n);
  assert.equal(plan.invoiceTaxCents, 500n);
  assert.equal(plan.municipalTaxCents, 200n);
  assert.equal(kind(plan, "RULE")[0].amountCents, 7360n);
  assert.equal(kind(plan, "RESIDUAL")[0].amountCents, 2540n);
  assert.equal(kind(plan, "PLATFORM_MARGIN")[0].amountCents, 124n);
  balanced(plan);
});

test("T-E1: ausência de regra preserva a reserva sem designar recebedor", () => {
  for (const yardActive of [true, false]) {
    const plan = calculatePayoutPlan({
      serviceDueCents: 10_000n, gatewayFeeCents: 0n,
      invoiceRate: "5", municipalRate: "2", platformMarginRate: "0",
      yardActive, rule: null, profileShares: [],
    });
    assert.deepEqual(plan.holds, [{
      dueRecipientId: null, amountCents: 9300n, remainingCents: 9300n,
      reason: yardActive ? "NO_RULE" : "YARD_INACTIVE", status: "DUE",
    }]);
  }
});

test("T-E1: reserva com regra exige recebedor direto ou do perfil", () => {
  const direct: PayoutCalculationInput = {
    ...base,
    rule: { kind: "DIRECT", id: "rule", version: 1, recipientId: "", percentage: "80", recipient: pending },
  };
  assert.throws(() => calculatePayoutPlan(direct), /missing_due_recipient/);
  assert.throws(() => calculatePayoutPlan(profile([share("", "100", 1n, pending)])), /missing_due_recipient/);
});
