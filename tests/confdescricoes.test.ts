import assert from "node:assert/strict";
import { test } from "node:test";

import { parseLegacyCheckBody } from "../src/modules/release/legacy-billed-period-check.validators.js";

function confirmedWithCharges(secondDescription: string) {
  return {
    status: "confirmed",
    legacy_billed_through: "2026-06-14",
    expected_check_id: null,
    other_charges: {
      answer: "posted",
      new_items: [
        { kind: "ADDITIONAL", description: "Taxa de inspeção", amount: "12.34" },
        { kind: "ADDITIONAL", description: secondDescription, amount: "12.34" },
      ],
    },
  };
}

test("CA-15: rejeita descrições equivalentes com caixa, espaços e acento decomposto", () => {
  const body = confirmedWithCharges("TAXA   DE  INSPEC\u0327A\u0303O");

  assert.throws(() => parseLegacyCheckBody(body), {
    name: "ReleaseError",
    statusCode: 422,
    code: "RELEASE_LEGACY_CHECK_INVALID",
    reason: "other_charges_repeated",
  });
});

test("CA-15: aceita descrições distintas de mesmo valor e preserva a grafia", () => {
  const body = confirmedWithCharges("TAXA   DE  REMOC\u0327A\u0303O");

  assert.deepEqual(parseLegacyCheckBody(body).otherCharges, {
    answer: "posted",
    newItems: [
      { kind: "ADDITIONAL", description: "Taxa de inspeção", amount: "12.34" },
      { kind: "ADDITIONAL", description: "TAXA   DE  REMOC\u0327A\u0303O", amount: "12.34" },
    ],
    existingChargeIds: [],
  });
});
