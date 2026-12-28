import assert from "node:assert/strict";
import test from "node:test";

import { splitInsurancePremiumCentavos } from "../src/modules/insurance-policies/insurance-installment-amounts.js";

test("parcela única conserva o prêmio integral", () => {
  assert.deepEqual(splitInsurancePremiumCentavos(100_000, 1), [100_000]);
});

test("divisão exata produz parcelas iguais", () => {
  assert.deepEqual(splitInsurancePremiumCentavos(99_999, 3), [33_333, 33_333, 33_333]);
});

test("R$ 1.000,00 em três parcelas conserva a soma e distribui o resíduo na ordem", () => {
  const amounts = splitInsurancePremiumCentavos(100_000, 3);

  assert.equal(amounts.reduce((sum, amount) => sum + amount, 0), 100_000);
  assert.ok(Math.max(...amounts) - Math.min(...amounts) <= 1);
  assert.deepEqual(amounts, [33_334, 33_333, 33_333]);
});

test("limite de 99 parcelas distribui mais de um centavo de resíduo", () => {
  const amounts = splitInsurancePremiumCentavos(100_000, 99);

  assert.equal(amounts.length, 99);
  assert.equal(amounts.reduce((sum, amount) => sum + amount, 0), 100_000);
  assert.deepEqual(amounts.slice(0, 10), Array(10).fill(1_011));
  assert.deepEqual(amounts.slice(10), Array(89).fill(1_010));
});

test("aceita prêmio zero e parcelas de zero centavo", () => {
  assert.deepEqual(splitInsurancePremiumCentavos(0, 3), [0, 0, 0]);
  assert.deepEqual(splitInsurancePremiumCentavos(2, 3), [1, 1, 0]);
});

test("conserva a soma no maior inteiro seguro em centavos", () => {
  const amounts = splitInsurancePremiumCentavos(Number.MAX_SAFE_INTEGER, 2);

  assert.deepEqual(amounts, [4_503_599_627_370_496, 4_503_599_627_370_495]);
  assert.equal(amounts.reduce((sum, amount) => sum + amount, 0), Number.MAX_SAFE_INTEGER);
});

test("rejeita valores fora do contrato de centavos e quantidade", () => {
  for (const totalCentavos of [-1, 0.1, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity]) {
    assert.throws(() => splitInsurancePremiumCentavos(totalCentavos, 1), RangeError);
  }

  for (const installmentCount of [0, 1.5, 100, NaN, Infinity]) {
    assert.throws(() => splitInsurancePremiumCentavos(100_000, installmentCount), RangeError);
  }
});
