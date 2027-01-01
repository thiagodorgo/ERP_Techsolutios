import assert from "node:assert/strict";
import test from "node:test";

import { ChargeError } from "../src/modules/charging/charge.types.js";
import { assertEntryChargeDecimal12_2 } from "../src/modules/charging/charge.validators.js";

function expectBoundError(
  quantity: unknown,
  unitAmount: unknown,
  reason: string,
): void {
  assert.throws(
    () => assertEntryChargeDecimal12_2(quantity, unitAmount),
    (error: unknown) =>
      error instanceof ChargeError
      && error.statusCode === 422
      && error.reason === reason
      && "field" in error
      && error.field === ({
        informed_quantity_out_of_range: "informedQuantity",
        unit_amount_out_of_range: "unitAmount",
        total_amount_out_of_range: "totalAmount",
      } as Record<string, string>)[reason],
  );
}

test("T-J5-05 memória — Decimal(12,2) aceita o teto quando o produto cabe", () => {
  assert.doesNotThrow(() => assertEntryChargeDecimal12_2("9999999999.99", "1.00"));
});

test("T-J5-05 memória — quantidade acima do Decimal(12,2) indica o campo", () => {
  expectBoundError("10000000000.00", "1.00", "informed_quantity_out_of_range");
});

test("T-J5-05 memória — unitário acima do Decimal(12,2) indica o campo", () => {
  expectBoundError("1.00", "10000000000.00", "unit_amount_out_of_range");
});

test("T-J5-05 memória — produto acima do Decimal(12,2) indica o campo", () => {
  expectBoundError("9999999999.99", "1.01", "total_amount_out_of_range");
});
