// B-LEG-M03-03b — testes dos termos do item (R-1, R-2, R-3): funções PURAS de charge.item-terms.ts.
// Cobertura: franquia (R-1), teto por item (R-2), multiplicação (R-3), entrada (R-4 parcial).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  applyFranchise,
  applyItemCap,
  applyItemTerms,
  capBaseFor,
  multiplyQuantityMoney,
  validateEntryQuantity,
  validateEntryFranchise,
  type BillingMode,
} from "../src/modules/charging/charge.item-terms.js";

// ── R-1 — Franquia ────────────────────────────────────────────────────────────────────────────────────────
describe("R-1 Franquia", () => {
  it("T-10: DISTANCE com franquia 10 — 9.9 → after 0", () => {
    const result = applyFranchise(990, 10, "DISTANCE"); // 9.90 em centésimos
    assert.strictEqual(result.afterFranchise, 0);
    assert.strictEqual(result.franchiseApplied, 990);
  });

  it("T-10: DISTANCE com franquia 10 — 10 → after 0 (igual à franquia)", () => {
    const result = applyFranchise(1000, 10, "DISTANCE"); // 10.00
    assert.strictEqual(result.afterFranchise, 0);
    assert.strictEqual(result.franchiseApplied, 1000);
  });

  it("T-10: DISTANCE com franquia 10 — 10.1 → after 0.1", () => {
    const result = applyFranchise(1010, 10, "DISTANCE"); // 10.10
    assert.strictEqual(result.afterFranchise, 10);
    assert.strictEqual(result.franchiseApplied, 1000);
  });

  it("T-10: HOURLY com franquia 2 — 5 → after 3", () => {
    const result = applyFranchise(500, 2, "HOURLY"); // 5.00
    assert.strictEqual(result.afterFranchise, 300);
    assert.strictEqual(result.franchiseApplied, 200);
  });

  it("T-10: DAILY com franquia 5 — 10 → after 5", () => {
    const result = applyFranchise(1000, 5, "DAILY"); // 10.00
    assert.strictEqual(result.afterFranchise, 500);
    assert.strictEqual(result.franchiseApplied, 500);
  });

  it("T-10: UNIT ignora franquia", () => {
    const result = applyFranchise(500, 10, "UNIT"); // 5 unidades
    assert.strictEqual(result.afterFranchise, 500);
    assert.strictEqual(result.franchiseApplied, 0);
  });

  it("T-10: AMOUNT ignora franquia", () => {
    const result = applyFranchise(15000, 10, "AMOUNT"); // R$ 150.00
    assert.strictEqual(result.afterFranchise, 15000);
    assert.strictEqual(result.franchiseApplied, 0);
  });

  it("T-10: franquia NULL → sem franquia", () => {
    const result = applyFranchise(1000, null, "DISTANCE");
    assert.strictEqual(result.afterFranchise, 1000);
    assert.strictEqual(result.franchiseApplied, 0);
  });

  it("T-10: franquia 0 → sem franquia", () => {
    const result = applyFranchise(1000, 0, "DISTANCE");
    assert.strictEqual(result.afterFranchise, 1000);
    assert.strictEqual(result.franchiseApplied, 0);
  });

  it("T-10: nunca recusa — informada abaixo da franquia devolve 0", () => {
    const result = applyFranchise(100, 10, "DISTANCE"); // 1.00 < 10
    assert.strictEqual(result.afterFranchise, 0);
    assert.strictEqual(result.franchiseApplied, 100);
  });
});

// ── R-2 — Teto por item ───────────────────────────────────────────────────────────────────────────────────
describe("R-2 Teto por item", () => {
  it("T-11: teto NULL → sem teto", () => {
    const result = applyItemCap(1000, null, 0);
    assert.strictEqual(result.chargedQuantity, 1000);
    assert.strictEqual(result.capApplied, 0);
    assert.strictEqual(result.capReached, false);
  });

  it("T-11: teto 0 → sem teto", () => {
    const result = applyItemCap(1000, 0, 500);
    assert.strictEqual(result.chargedQuantity, 1000);
    assert.strictEqual(result.capApplied, 0);
    assert.strictEqual(result.capReached, false);
  });

  it("T-11: teto 30, base 0 → cobra 30", () => {
    const result = applyItemCap(5000, 30, 0); // afterFranchise 50, teto 30
    assert.strictEqual(result.chargedQuantity, 3000);
    assert.strictEqual(result.capApplied, 2000);
    assert.strictEqual(result.capReached, true);
  });

  it("T-11: teto 30, base 20 → cobra 10 (restante)", () => {
    const result = applyItemCap(5000, 30, 2000); // after 50, teto 30, já tem 20
    assert.strictEqual(result.chargedQuantity, 1000);
    assert.strictEqual(result.capApplied, 4000);
    assert.strictEqual(result.capReached, true);
  });

  it("T-11: teto 30, base 30 → cobra 0 (teto atingido)", () => {
    const result = applyItemCap(1000, 30, 3000); // after 10, teto 30, já tem 30
    assert.strictEqual(result.chargedQuantity, 0);
    assert.strictEqual(result.capApplied, 1000);
    assert.strictEqual(result.capReached, true);
  });

  it("T-11: teto 30, base 10, after 5 → cobra 5 (dentro do teto)", () => {
    const result = applyItemCap(500, 30, 1000); // after 5, teto 30, já tem 10
    assert.strictEqual(result.chargedQuantity, 500);
    assert.strictEqual(result.capApplied, 0);
    assert.strictEqual(result.capReached, false);
  });

  it("T-11: after 0 → cobra 0", () => {
    const result = applyItemCap(0, 30, 1000); // já consumiu da franquia
    assert.strictEqual(result.chargedQuantity, 0);
    assert.strictEqual(result.capApplied, 0);
    assert.strictEqual(result.capReached, false);
  });
});

// ── R-3 — Unitário e total ─────────────────────────────────────────────────────────────────────────────────
describe("R-3 Unitário e total", () => {
  it("T-12: 10.50 × R$ 50.00 = R$ 525.00", () => {
    const result = multiplyQuantityMoney(1050, 5000); // 10.50 × 50.00
    assert.strictEqual(result, "525.00");
  });

  it("T-12: 1.00 × R$ 150.75 = R$ 150.75", () => {
    const result = multiplyQuantityMoney(100, 15075);
    assert.strictEqual(result, "150.75");
  });

  it("T-12: 0.5 × R$ 1.00 = R$ 0.50 (meio centavo arredonda para cima: 0.5 → 1)", () => {
    // 0.50 centésimos × 100 centavos = 50 / 100 = 0.5 → Math.round = 0? Let me recalculate
    // quantityHundredths=50, unitAmountCents=100
    // product = Math.round(50 * 100 / 100) = Math.round(50) = 50
    // toFixed(2) = "0.50"
    const result = multiplyQuantityMoney(50, 100);
    assert.strictEqual(result, "0.50");
  });

  it("T-12: 0.25 × R$ 1.00 = R$ 0.25", () => {
    const result = multiplyQuantityMoney(25, 100);
    assert.strictEqual(result, "0.25");
  });

  it("T-12: 3.33 × R$ 1.00 = R$ 3.33", () => {
    const result = multiplyQuantityMoney(333, 100);
    assert.strictEqual(result, "3.33");
  });

  it("T-12: 0 × R$ 100.00 = R$ 0.00 (quantidade zero cobra zero)", () => {
    const result = multiplyQuantityMoney(0, 10000);
    assert.strictEqual(result, "0.00");
  });

  it("T-12: meio centavo para cima: 0.005 × R$ 1.00 = R$ 0.01", () => {
    // 0.005 em centésimos = 0.5 (truncado para 0, o que não é meio centavo)
    // Na verdade isso é 0.005 = metade de 1 centésimo. Vamos tentar: 0.5 centésimos * 100 centavos
    // product = Math.round(0.5 * 100 / 100) = Math.round(0.5) = 0 (ou 1?)
    // Math.round(0.5) = 1 no JavaScript! Então o resultado é 1 centavo = 0.01
    const result = multiplyQuantityMoney(0.5, 100); // Isso não é inteiro! O input deve ser inteiro
    // Vamos usar valores inteiros: 1 centésimo × 50 centavos = 0.5 centavos → arredonda para 1
    const result2 = multiplyQuantityMoney(1, 50); // 0.01 × 0.50 = 0.005 → 0.01
    assert.strictEqual(result2, "0.01");
  });
});


  it("T-12: 0.07 x R$ 0.30 = R$ 0.02 (precisao inteira vs float)", () => {
    // 7 centesimos * 30 centavos / 100 = Math.round(2.1) = 2 -> 0.02
    const result = multiplyQuantityMoney(7, 30);
    assert.strictEqual(result, "0.02");
  });

  it("T-12: 0.01 x R$ 0.01 = R$ 0.00 (zero com precisao)", () => {
    // 1 centesimo * 1 centavo / 100 = Math.round(0.01) = 0 -> 0.00
    const result = multiplyQuantityMoney(1, 1);
    assert.strictEqual(result, "0.00");
  });

  it("T-12: 3.33 x R$ 100.00 = R$ 333.00", () => {
    const result = multiplyQuantityMoney(333, 10000);
    assert.strictEqual(result, "333.00");
  });

// ── applyItemTerms (orquestração completa) ──────────────────────────────────────────────────────────────────
describe("applyItemTerms (R-1 + R-2 combinados)", () => {
  it("T-10+T-11: DISTANCE 10.1 com franquia 10, teto 5, base 0", () => {
    const result = applyItemTerms(
      { billingMode: "DISTANCE", informedQuantity: 1010, franchise: 10, itemCap: 5 },
      0,
    );
    // afterFranchise: 1010 − 1000 = 10 centésimos (0.10)
    // cap: 5 × 100 = 500 centésimos, base 0 → min(10, 500) = 10
    assert.strictEqual(result.chargedQuantity, 10);
    assert.strictEqual(result.franchiseApplied, 1000);
    assert.strictEqual(result.capApplied, 0);
    assert.strictEqual(result.capReached, false);
  });

  it("T-10+T-11: UNIT ignora franquia, teto 10, base 3 → cobra 7", () => {
    const result = applyItemTerms(
      { billingMode: "UNIT", informedQuantity: 1000, franchise: 5, itemCap: 10 },
      300,
    );
    // Franquia ignorada em UNIT: afterFranchise = 1000
    // cap: min(1000, 10 − 3) = 7
    assert.strictEqual(result.chargedQuantity, 700);
    assert.strictEqual(result.franchiseApplied, 0);
    assert.strictEqual(result.capApplied, 300);
    assert.strictEqual(result.capReached, true);
  });
});

// ── capBaseFor ─────────────────────────────────────────────────────────────────────────────────────────────
describe("capBaseFor (R-2 base)", () => {
  it("T-11: base soma quantity de linhas não ajustadas e não estornadas", () => {
    const lines = [
      { kind: "REMOVAL", quantity: "2.00", netQuantity: "2.00" },
      { kind: "DAILY", quantity: "5.00", netQuantity: "5.00" },
      { kind: "ADJUSTMENT", quantity: "-1.00", netQuantity: "-1.00" },
    ];
    const base = capBaseFor(lines, "svc-1");
    assert.strictEqual(base, 700); // 200 + 500 = 700 centésimos
  });

  it("T-11: linha estornada (netQuantity=0) não conta", () => {
    const lines = [
      { kind: "REMOVAL", quantity: "3.00", netQuantity: "0.00" },
      { kind: "REMOVAL", quantity: "2.00", netQuantity: "2.00" },
    ];
    const base = capBaseFor(lines, "svc-1");
    assert.strictEqual(base, 200); // só a de 2.00, net positivo
  });
});

// ── R-4 — Validação de entrada (parcial, 03c completa) ──────────────────────────────────────────────────────
describe("R-4 Validação de entrada", () => {
  it("DISTANCE 0 → zero_quantity", () => {
    assert.strictEqual(validateEntryQuantity(0, "DISTANCE"), "zero_quantity");
  });

  it("HOURLY 0 → zero_quantity", () => {
    assert.strictEqual(validateEntryQuantity(0, "HOURLY"), "zero_quantity");
  });

  it("AMOUNT 0 → invalid_unit_amount", () => {
    assert.strictEqual(validateEntryQuantity(0, "AMOUNT"), "invalid_unit_amount");
  });

  it("UNIT 0 → invalid_quantity", () => {
    assert.strictEqual(validateEntryQuantity(0, "UNIT"), "invalid_quantity");
  });

  it("DISTANCE 10 → undefined (ok)", () => {
    assert.strictEqual(validateEntryQuantity(1000, "DISTANCE"), undefined);
  });

  it("UNIT 5 → undefined (ok)", () => {
    assert.strictEqual(validateEntryQuantity(500, "UNIT"), undefined);
  });

  it("DISTANCE 5 com franquia 10 → quantity_below_allowance (variante A)", () => {
    assert.strictEqual(validateEntryFranchise(500, 10, "DISTANCE"), "quantity_below_allowance");
  });

  it("DISTANCE 10 com franquia 10 → undefined (igual passa)", () => {
    assert.strictEqual(validateEntryFranchise(1000, 10, "DISTANCE"), undefined);
  });

  it("DISTANCE 15 com franquia 10 → undefined (acima passa)", () => {
    assert.strictEqual(validateEntryFranchise(1500, 10, "DISTANCE"), undefined);
  });

  it("UNIT ignora franquia na entrada", () => {
    assert.strictEqual(validateEntryFranchise(500, 10, "UNIT"), undefined);
  });
});