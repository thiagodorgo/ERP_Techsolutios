import assert from "node:assert/strict";
import test from "node:test";
import { parseOptionalAuthorizedUntil, parseAuthorizedUntilChange, parseExpectedAuthorizedUntil } from "../src/modules/provider-vehicles/provider-vehicle.validators.js";
import { ProviderVehicleError } from "../src/modules/provider-vehicles/provider-vehicle.types.js";

const cases: Array<[unknown, string | null]> = [
  ["2026-12-25", "2026-12-26T02:59:59.999Z"], ["2024-02-29", "2024-03-01T02:59:59.999Z"],
  ["2026-12-25T23:59:59.999-03:00", "2026-12-26T02:59:59.999Z"],
  [" 2026-12-25 ", "2026-12-26T02:59:59.999Z"],
  ["1", null], ["12/25/2026", null], ["2026-02-31", null], [0, null], [false, null], [[], null], [{}, null],
  ["10000-01-01", null], ["2026-13-01", null], ["2026-00-01", null], ["2026-01-00", null],
  ["2025-02-29", null], ["2026-04-31", null], ["2026-1-01", null], ["2026-01-1", null],
  ["2026-12-25T00:00:00Z", null], ["2026-12-25T23:59:59.999Z", null],
  ["2026-02-31T23:59:59.999-03:00", null], [true, null], [123, null],
];
const doors: Array<[string, (v: unknown) => Date | null | undefined]> = [
  ["cadastro", parseOptionalAuthorizedUntil],
  ["mudança", (v) => parseAuthorizedUntilChange({ authorized_until: v })],
  ["esperada", (v) => parseExpectedAuthorizedUntil({ expected_authorized_until: v })],
];
for (const [name, parse] of doors) {
  for (const [input, expected] of cases) {
    test(`${name}: ${JSON.stringify(input)}`, () => {
      if (expected) assert.equal(parse(input)?.toISOString(), expected);
      else assert.throws(() => parse(input), (e: unknown) => e instanceof ProviderVehicleError && e.statusCode === 400 && e.reason === "invalid_date");
    });
  }
}
test("ausência, nulo e branco preservam a semântica de cada porta", () => {
  assert.equal(parseOptionalAuthorizedUntil(undefined), undefined);
  assert.equal(parseOptionalAuthorizedUntil(null), undefined);
  assert.equal(parseOptionalAuthorizedUntil("  "), undefined);
  assert.equal(parseAuthorizedUntilChange({}), undefined);
  assert.equal(parseAuthorizedUntilChange({ authorized_until: null }), null);
  assert.equal(parseAuthorizedUntilChange({ authorized_until: "  " }), null);
  assert.equal(parseExpectedAuthorizedUntil({}), undefined);
  assert.equal(parseExpectedAuthorizedUntil({ expected_authorized_until: null }), null);
  assert.throws(() => parseExpectedAuthorizedUntil({ expected_authorized_until: "  " }), (e: unknown) => e instanceof ProviderVehicleError && e.statusCode === 400 && e.reason === "invalid_date");
});
