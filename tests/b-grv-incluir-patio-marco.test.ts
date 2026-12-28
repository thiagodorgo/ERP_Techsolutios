import assert from "node:assert/strict";
import test from "node:test";

import { resolveLegacyArchiveInclusionPeriod } from "../src/modules/legacy-archive/legacy-archive-inclusion-period.js";

const declaredEntryAt = new Date("2026-01-05T10:00:00Z");
const approvedAt = new Date("2026-01-12T14:00:00Z");
const confirmedAt = new Date("2026-01-15T16:00:00Z");

for (const origin of ["waiting", "excluded"] as const) {
  test(`incluir: ${origin} fica bloqueado antes da conferência`, () => {
    assert.deepEqual(
      resolveLegacyArchiveInclusionPeriod({ origin, declaredEntryAt, approvedAt, confirmedAt: null }),
      { blocked: true, declaredEntryAt, billingStartAt: null },
    );
  });

  test(`incluir: ${origin} fica bloqueado sem aprovação registrada`, () => {
    assert.deepEqual(
      resolveLegacyArchiveInclusionPeriod({ origin, declaredEntryAt, approvedAt: null, confirmedAt }),
      { blocked: true, declaredEntryAt, billingStartAt: null },
    );
  });
}

test("incluir: em espera cobra desde a entrada declarada depois da conferência", () => {
  assert.deepEqual(
    resolveLegacyArchiveInclusionPeriod({ origin: "waiting", declaredEntryAt, approvedAt, confirmedAt }),
    { blocked: false, declaredEntryAt, billingStartAt: declaredEntryAt },
  );
});

test("incluir: excluído cobra desde a aprovação e preserva a entrada declarada", () => {
  assert.deepEqual(
    resolveLegacyArchiveInclusionPeriod({ origin: "excluded", declaredEntryAt, approvedAt, confirmedAt }),
    { blocked: false, declaredEntryAt, billingStartAt: approvedAt },
  );
});
