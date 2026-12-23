// B-LEG-M03-03b — T-10, T-11 e T-12 do plano v3 (§9): as funções PURAS de charge.item-terms.ts, a implementação
// única de R-1 (franquia), R-2 (teto por item, base "já lançado") e R-3 (quantidade × unitário, meio centavo para
// cima). Os critérios citam a regra do §2 do plano; não a reescrevem.
import assert from "node:assert/strict";
import test from "node:test";

import {
  applyFranchise,
  applyItemCap,
  applyItemTerms,
  capBaseFor,
  formatHundredths,
  multiplyQuantityMoney,
  toHundredths,
  type CapBaseLine,
  type ItemBillingMode,
} from "../src/modules/charging/charge.item-terms.js";
import { multiplyMoney } from "../src/modules/charging/charge.validators.js";

const ITEM = "11111111-1111-4111-8111-111111111111";
const OTHER_ITEM = "22222222-2222-4222-8222-222222222222";

function terms(billingMode: ItemBillingMode, informedQuantity: string, franchise: number | null, itemCap: number | null, capBase = 0, unitAmount = "1.00") {
  return applyItemTerms({ billingMode, informedQuantity, franchise, itemCap, unitAmount, capBase });
}

// ── T-10 — R-1 franquia ──────────────────────────────────────────────────────────────────────────────────
test("T-10/A-10 (R-1): km 9,9, 10 e 10,1 com franquia 10 → cobrada 0, 0 e 0,1; a franquia aplicada é o que descontou", () => {
  assert.deepEqual(
    ["9.90", "10.00", "10.10"].map((km) => {
      const result = terms("DISTANCE", km, 10, null);
      return [result.chargedQuantity, result.franchiseApplied];
    }),
    [
      ["0.00", "9.90"],
      ["0.00", "10.00"],
      ["0.10", "10.00"],
    ],
  );
});

test("T-10 (R-1): hora — 3 h com franquia de 1 h cobra 2; dentro da franquia cobra 0, nunca recusa", () => {
  assert.equal(terms("HOURLY", "3.00", 1, null).chargedQuantity, "2.00");
  assert.equal(terms("HOURLY", "0.50", 1, null).chargedQuantity, "0.00");
});

test("T-10 (R-1): a franquia vale também para DAILY (a diária do motor usa os mesmos termos)", () => {
  assert.equal(terms("DAILY", "5.00", 2, null).chargedQuantity, "3.00");
});

test("T-10 (R-1): UNIT e AMOUNT ignoram a franquia cadastrada", () => {
  for (const mode of ["UNIT", "AMOUNT"] as const) {
    const result = terms(mode, "1.00", 10, null);
    assert.equal(result.chargedQuantity, "1.00", mode);
    assert.equal(result.franchiseApplied, "0.00", mode);
  }
});

test("T-10 (R-1): franquia NULL, 0 ou negativa = sem franquia", () => {
  for (const franchise of [null, 0, -3]) {
    assert.equal(terms("DISTANCE", "7.50", franchise, null).chargedQuantity, "7.50", String(franchise));
  }
});

test("T-10 (R-1): nunca lança erro e nunca devolve negativo, em toda a grade de quantidade × franquia", () => {
  for (let informed = 0; informed <= 3000; informed += 37) {
    for (const franchise of [null, 0, 1, 10, 25, 60]) {
      const result = applyFranchise(informed, franchise === null ? 0 : franchise * 100, "DISTANCE");
      assert.ok(result.afterFranchise >= 0, `${informed}/${franchise}`);
      assert.equal(result.afterFranchise + result.franchiseApplied, informed);
    }
  }
});

// ── T-11 — R-2 teto por item ─────────────────────────────────────────────────────────────────────────────
function line(partial: Partial<CapBaseLine> & { id: string }): CapBaseLine {
  return { kind: "ADDITIONAL", quantity: "1.00", totalAmount: "10.00", serviceCatalogId: ITEM, ...partial };
}

test("T-11/A-11 (R-2): linha lançada e NÃO paga conta na base (a base não olha settled_at)", () => {
  const unpaid = { ...line({ id: "a", quantity: "2.00" }), settledAt: undefined };
  const paid = { ...line({ id: "b", quantity: "1.00" }), settledAt: new Date("2026-12-01T12:00:00Z") };
  assert.equal(capBaseFor([unpaid, paid], ITEM), 300);
});

test("T-11 (R-2): a base soma a COBRADA, não a informada — 60 km com franquia 25 conta 35", () => {
  const first = terms("DISTANCE", "60.00", 25, null);
  assert.equal(first.chargedQuantity, "35.00");
  const ledger = [{ ...line({ id: "a", quantity: first.chargedQuantity, totalAmount: "35.00" }), informedQuantity: "60.00" }];
  assert.equal(capBaseFor(ledger, ITEM), 3500);
});

test("T-11 (R-2): linha totalmente estornada não conta; estorno parcial e linha de valor zero sem ajuste contam", () => {
  const ledger: CapBaseLine[] = [
    line({ id: "estornada", quantity: "3.00", totalAmount: "30.00" }),
    line({ id: "ajuste-total", kind: "ADJUSTMENT", quantity: "1.00", totalAmount: "-30.00", serviceCatalogId: undefined, adjustmentOfChargeId: "estornada" }),
    line({ id: "parcial", quantity: "2.00", totalAmount: "20.00" }),
    line({ id: "ajuste-parcial", kind: "ADJUSTMENT", quantity: "1.00", totalAmount: "-5.00", serviceCatalogId: undefined, adjustmentOfChargeId: "parcial" }),
    line({ id: "zero-franquia", quantity: "0.00", totalAmount: "0.00" }),
  ];
  assert.equal(capBaseFor(ledger, ITEM), 200);
});

test("T-11 (R-2): só o mesmo item conta; ADJUSTMENT nunca conta por si", () => {
  const ledger: CapBaseLine[] = [
    line({ id: "a", quantity: "1.00" }),
    line({ id: "b", quantity: "4.00", serviceCatalogId: OTHER_ITEM }),
    line({ id: "c", kind: "ADJUSTMENT", quantity: "9.00", totalAmount: "9.00", serviceCatalogId: ITEM }),
  ];
  assert.equal(capBaseFor(ledger, ITEM), 100);
});

test("T-11 (R-2): teto 5 com 3 lançadas cobra 2 e marca o teto atingido", () => {
  const result = terms("UNIT", "4.00", null, 5, 300);
  assert.equal(result.chargedQuantity, "2.00");
  assert.equal(result.capApplied, "2.00");
  assert.equal(result.capReached, true);
});

test("T-11 (R-2): teto já consumido cobra 0 e não recusa; abaixo do teto não marca", () => {
  assert.equal(terms("UNIT", "1.00", null, 5, 500).chargedQuantity, "0.00");
  const below = terms("UNIT", "1.00", null, 5, 300);
  assert.equal(below.chargedQuantity, "1.00");
  assert.equal(below.capReached, false);
});

test("T-11 (R-2): teto 0 ou NULL não limita", () => {
  for (const cap of [0, null]) {
    const result = terms("UNIT", "9.00", null, cap, 99_900);
    assert.equal(result.chargedQuantity, "9.00", String(cap));
    assert.equal(result.capReached, false, String(cap));
  }
});

test("T-11 (R-2): ordem fixa, franquia antes do teto — 30 km, franquia 10, teto 15 com 0 lançado cobra 15", () => {
  const result = terms("DISTANCE", "30.00", 10, 15);
  assert.equal(result.franchiseApplied, "10.00");
  assert.equal(result.capApplied, "5.00");
  assert.equal(result.chargedQuantity, "15.00");
});

test("T-11 (R-2): propriedade — a cobrada nunca passa do que resta do teto nem do que sobrou da franquia", () => {
  for (let after = 0; after <= 2000; after += 53) {
    for (const cap of [0, 100, 500, 1000]) {
      for (const base of [0, 50, 400, 1200]) {
        const result = applyItemCap(after, cap, base);
        assert.ok(result.chargedQuantity <= after);
        if (cap > 0) assert.ok(result.chargedQuantity <= Math.max(0, cap - base));
        assert.equal(result.chargedQuantity + result.capApplied, after);
      }
    }
  }
});

// ── T-12 — R-3 quantidade × unitário ─────────────────────────────────────────────────────────────────────
test("T-12/A-13 (R-3): 0,15 × 0,30 = 0,05 (meio centavo para cima); 10,1 × 1,00 = 10,10", () => {
  assert.equal(multiplyQuantityMoney(15, 30), "0.05");
  assert.equal(multiplyQuantityMoney(1010, 100), "10.10");
  assert.equal(terms("DISTANCE", "0.15", null, null, 0, "0.30").totalAmount, "0.05");
});

test("T-12 (R-3): multiplyMoney (lançamento manual) usa a MESMA implementação — 0,15 × 0,30 = 0,05", () => {
  assert.equal(multiplyMoney("0.15", "0.30"), "0.05");
  assert.equal(multiplyMoney("1.00", "150.00"), "150.00");
});

test("T-12 (R-3): propriedade — o total é sempre inteiro de centavos e igual à conta exata em BigInt", () => {
  for (let quantity = 0; quantity <= 4000; quantity += 13) {
    for (let unit = 0; unit <= 50_000; unit += 977) {
      const total = multiplyQuantityMoney(quantity, unit);
      assert.match(total, /^\d+\.\d{2}$/);
      const product = BigInt(quantity) * BigInt(unit);
      const expected = (product + 50n) / 100n;
      assert.equal(toHundredths(total), Number(expected), `${quantity} × ${unit}`);
    }
  }
});

test("T-12 (R-3): conversões exatas — string canônica ida e volta, terceiro decimal arredonda para cima", () => {
  assert.equal(toHundredths("10.1"), 1010);
  assert.equal(toHundredths("2.500000"), 250);
  assert.equal(toHundredths("0.005"), 1);
  assert.equal(formatHundredths(5), "0.05");
  assert.equal(formatHundredths(-1234), "-12.34");
});
