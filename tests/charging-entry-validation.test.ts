import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  ChargeEntryError,
  validateEntryComposition,
  type EntryBelowAllowancePolicy,
  type ResolvedEntryItem,
} from "../src/modules/charging/charge.entry.js";

const item = (overrides: Partial<ResolvedEntryItem> = {}): ResolvedEntryItem => ({
  serviceCatalogId: randomUUID(),
  kind: "ADDITIONAL",
  billingMode: "DISTANCE",
  informedQuantity: "10.00",
  unitAmount: "0.30",
  freeAllowance: "10.00",
  quantityCap: null,
  ...overrides,
});

function reasonOf(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    assert.ok(error instanceof ChargeEntryError);
    return error.reason;
  }
  assert.fail("expected ChargeEntryError");
}

test("charging-entry-validation — políticas A e B", () => {
  const cases: readonly [EntryBelowAllowancePolicy, string, string | undefined][] = [
    ["REJECT", "9.90", "quantity_below_allowance"],
    ["REJECT", "10.00", undefined],
    ["REJECT", "10.10", undefined],
    ["ALLOW", "9.90", undefined],
  ];
  for (const [policy, informedQuantity, expectedReason] of cases) {
    const action = () => validateEntryComposition({ items: [item({ informedQuantity })] }, policy);
    if (expectedReason) assert.equal(reasonOf(action), expectedReason);
    else assert.equal(action().items.length, 1);
  }
});

test("charging-entry-routes — lote vazio e XOR isenção", () => {
  assert.equal(reasonOf(() => validateEntryComposition({}, "REJECT")), "no_charge_items");
  assert.equal(
    reasonOf(() => validateEntryComposition({ items: [item()], exemptionReason: "Autorização válida" }, "REJECT")),
    "exemption_with_items",
  );
  assert.equal(validateEntryComposition({ exemptionReason: "  Autorização válida  " }, "REJECT").exemptionReason, "Autorização válida");
});

test("charging-entry-routes — matriz R-4", () => {
  const invalid: readonly [ResolvedEntryItem, string][] = [
    [item({ informedQuantity: "0.00" }), "zero_quantity"],
    [item({ billingMode: "HOURLY", informedQuantity: "0.00" }), "zero_quantity"],
    [item({ billingMode: "AMOUNT", informedQuantity: "1.00", unitAmount: "0.00" }), "invalid_unit_amount"],
    [item({ billingMode: "UNIT", informedQuantity: "1.50" }), "invalid_quantity"],
    [item({ billingMode: "DAILY" }), "daily_item_is_engine_only"],
  ];
  for (const [candidate, reason] of invalid) {
    assert.equal(reasonOf(() => validateEntryComposition({ items: [candidate] }, "REJECT")), reason);
  }
});
