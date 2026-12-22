import assert from "node:assert/strict";
import test from "node:test";

import { envSchema } from "../src/config/env.js";
import { requireLegacyM14CutoverDate } from "../src/modules/legacy-import/import-batch.runner.js";

test("M14-PROJ-M01 T-04c: corte aceita data civil real e rejeita forma ou calendário inválidos", () => {
  assert.equal(envSchema.safeParse({ LEGACY_M14_CUTOVER_DATE: "2026-11-18" }).success, true);
  assert.equal(envSchema.safeParse({ LEGACY_M14_CUTOVER_DATE: "18/11/2026" }).success, false);
  assert.equal(envSchema.safeParse({ LEGACY_M14_CUTOVER_DATE: "2026-02-30" }).success, false);
  assert.throws(() => requireLegacyM14CutoverDate(undefined), /legacy_m14_cutover_date_missing/);
  assert.equal(requireLegacyM14CutoverDate("2026-11-18"), "2026-11-18");
});
