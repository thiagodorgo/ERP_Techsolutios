import assert from "node:assert/strict";
import { moneyToCents } from "../../src/modules/charging/charge.validators.js";
import type { ProcessCharge } from "../../src/modules/charging/charge.types.js";

export const day = 86_400_000;
export const at = new Date("2026-12-31T12:00:00.000Z");
export const stays = [100, 180, 181, 1_000, 2_500];
export const entry = (days: number) => new Date(+at - days * day);

// A tarifa sintética tem centavos para detectar diferenças de arredondamento.
export function checkDailies(lines: readonly ProcessCharge[], days: number) {
  const count = Math.min(days, 180);
  assert.equal(lines.length, count);
  assert.equal(lines.reduce((sum, line) => sum + moneyToCents(line.totalAmount), 0), count * 4517);
  for (const [index, line] of lines.entries()) {
    assert.equal(line.kind, "DAILY");
    assert.equal(line.periodSeq, index + 1);
    assert.equal(line.refDate, entry(days - index).toISOString().slice(0, 10));
    assert.equal(line.unitAmount, "45.17");
    assert.equal(line.totalAmount, "45.17");
    assert.equal(line.quantity, "1.00");
    assert.equal(line.currency, "BRL");
  }
}
