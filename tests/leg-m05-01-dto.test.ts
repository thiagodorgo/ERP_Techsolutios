import assert from "node:assert/strict";
import test from "node:test";

import { toPayoutRecipientDto } from "../src/modules/payouts/payout.dto.js";

test("DTO de recebedor não expõe referência de conta nem tenant", () => {
  const dto = toPayoutRecipientDto({
    id: "r", tenantId: "t", yardId: "y", displayName: "Recebedor", status: "ACTIVE",
    paymentAccountRef: "segredo", createdBy: "u", updatedBy: "u",
    createdAt: new Date("2026-01-01T00:00:00Z"), updatedAt: new Date("2026-01-01T00:00:00Z"),
  });
  assert.deepEqual(Object.keys(dto).sort(), ["accountConfirmed", "displayName", "id", "status", "yardId"]);
  assert.equal(JSON.stringify(dto).includes("segredo"), false);
});
