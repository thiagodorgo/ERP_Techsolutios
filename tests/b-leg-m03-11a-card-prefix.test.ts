import assert from "node:assert/strict";
import test from "node:test";
import { sanitizeLegacyCardRow } from "../src/modules/legacy-import/card-sanitizer.js";

test("a neutral text carrier masks a valid 36-prefix card candidate", () => {
  const prefix = "36" + "0".repeat(11);
  const valid = Array.from({ length: 10 }, (_, digit) => prefix + digit).find((candidate) => {
    const sum = [...candidate].reverse().reduce((total, character, index) => {
      let value = Number(character);
      if (index % 2 === 1) { value *= 2; if (value > 9) value -= 9; }
      return total + value;
    }, 0);
    return sum % 10 === 0;
  });
  assert.ok(valid);
  const occurrences: Array<{ table: string; column: string }> = [];
  const result = sanitizeLegacyCardRow({ neutral: valid }, "contas", occurrences);
  assert.equal(result.neutral === valid, false);
  assert.equal(result.neutral, `************${valid.slice(-4)}`);
  assert.equal(occurrences.length, 1);
});

test("a neutral text carrier masks a valid 38-prefix card candidate", () => {
  const prefix = "38" + "0".repeat(11);
  const valid = Array.from({ length: 10 }, (_, digit) => prefix + digit).find((candidate) => {
    const sum = [...candidate].reverse().reduce((total, character, index) => {
      let value = Number(character);
      if (index % 2 === 1) { value *= 2; if (value > 9) value -= 9; }
      return total + value;
    }, 0);
    return sum % 10 === 0;
  });
  assert.ok(valid);
  const occurrences: Array<{ table: string; column: string }> = [];
  const result = sanitizeLegacyCardRow({ neutral: valid }, "contas", occurrences);
  assert.equal(result.neutral === valid, false);
  assert.equal(result.neutral, `************${valid.slice(-4)}`);
  assert.equal(occurrences.length, 1);
});
