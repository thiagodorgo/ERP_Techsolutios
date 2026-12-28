import assert from "node:assert/strict";
import test from "node:test";

import type { AccrualContext } from "../src/modules/charging/charge.types.js";
import {
  assertLegacyThroughDay,
  legacyCheckDays,
} from "../src/modules/release/legacy-billed-period-check.validators.js";

const context = {
  tenantId: "tenant-ca17",
  processId: "process-ca17",
  enteredAt: new Date("2026-06-10T17:30:00.000Z"),
  timezone: "America/Sao_Paulo",
  scope: "PUBLIC_AGREEMENT",
  model: "ROLLING_24H",
  cap: "SIX_MONTHS",
  suspensions: [],
} satisfies AccrualContext;

const lastCapDay = "2026-12-06";
const prepaid = { prepaid: true };
const note = "Diária paga antecipadamente no sistema antigo";

test("CA-17: antes da meia-noite do pátio, o último dia do teto exige antecipação justificada", () => {
  const days = legacyCheckDays(context, new Date("2026-12-06T02:59:59.999Z"));

  assert.deepEqual(days, { entryDay: "2026-06-10", today: "2026-12-05", lastCapDay });
  assert.throws(() => assertLegacyThroughDay({ prepaid: false }, lastCapDay, note, days), {
    statusCode: 422,
    reason: "billed_through_in_future",
  });
  assert.throws(() => assertLegacyThroughDay(prepaid, lastCapDay, null, days), {
    statusCode: 422,
    reason: "billed_through_in_future",
  });
  assert.doesNotThrow(() => assertLegacyThroughDay(prepaid, lastCapDay, note, days));
  assert.throws(() => assertLegacyThroughDay(prepaid, "2026-12-07", note, days), {
    statusCode: 422,
    reason: "billed_through_after_cap",
  });
});

test("CA-17: à meia-noite do pátio, o último dia do teto vira hoje", () => {
  const days = legacyCheckDays(context, new Date("2026-12-06T03:00:00.000Z"));

  assert.deepEqual(days, { entryDay: "2026-06-10", today: "2026-12-06", lastCapDay });
  assert.doesNotThrow(() => assertLegacyThroughDay({ prepaid: false }, lastCapDay, null, days));
  assert.throws(() => assertLegacyThroughDay(prepaid, "2026-12-07", note, days), {
    statusCode: 422,
    reason: "billed_through_after_cap",
  });
});
