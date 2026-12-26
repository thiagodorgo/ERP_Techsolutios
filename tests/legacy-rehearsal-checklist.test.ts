import assert from "node:assert/strict";
import test from "node:test";

import { computeCutoverWindow } from "../src/modules/legacy-import/cutover-gates.js";

test("T-10A-05: a janela usa a maior duração medida, margem de 1,5 e testes e aceite", () => {
  assert.equal(computeCutoverWindow([100, 201, 75], 40), 342);
  assert.equal(computeCutoverWindow([3, 2], 0), 5);
  assert.equal(computeCutoverWindow([0], 8), 8);
});

test("T-10A-05: a janela rejeita durações ausentes, inválidas ou inexatas", () => {
  assert.throws(() => computeCutoverWindow([], 0));
  for (const invalid of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => computeCutoverWindow([1, invalid], 0));
    assert.throws(() => computeCutoverWindow([1], invalid));
  }
  assert.throws(() => computeCutoverWindow([1], Number.MAX_SAFE_INTEGER));
});
