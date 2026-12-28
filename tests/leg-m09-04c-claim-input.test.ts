import assert from "node:assert/strict";
import { test } from "node:test";
import { parseClaimInput } from "../src/modules/authority/authority-removal-queue.validators.js";

test("empty claim input remains empty", () => {
  assert.deepEqual(parseClaimInput({}), {});
  assert.deepEqual(parseClaimInput(undefined), {});
});

test("valid estimates and zero are preserved", () => {
  assert.deepEqual(parseClaimInput({ estimatedKm: 12.5, estimatedMinutes: 30 }), { estimatedKm: 12.5, estimatedMinutes: 30 });
  assert.deepEqual(parseClaimInput({ estimatedKm: 0, estimatedMinutes: 0 }), { estimatedKm: 0, estimatedMinutes: 0 });
});

test("invalid estimates are rejected", () => {
  for (const field of ["estimatedKm", "estimatedMinutes"]) {
    for (const value of [-1, NaN, Infinity, -Infinity, "1", null, true]) {
      assert.throws(() => parseClaimInput({ [field]: value }), undefined, `${field}: ${String(value)}`);
    }
  }
});

test("untrusted extra fields never appear in the result", () => {
  assert.deepEqual(parseClaimInput({ estimatedKm: 2, driverId: "other", plate: "ABC", latitude: 10, longitude: 20, authorityId: "other", metadata: { driverId: "other" } }), { estimatedKm: 2 });
});
