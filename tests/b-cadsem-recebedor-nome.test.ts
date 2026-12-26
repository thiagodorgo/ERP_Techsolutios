import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryPayoutRepository } from "../src/modules/payouts/payout.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";

const actor = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002" };
const yardId = "00000000-0000-4000-8000-000000000003";
test("recebedores não inativos não repetem nome no mesmo pátio", async () => {
  const service = new PayoutService(new InMemoryPayoutRepository());
  const input = { yardId, displayName: "Recebedor", effectiveFrom: "2026-01-01T00:00:00Z" };
  await service.createRecipient(actor, input);
  await assert.rejects(service.createRecipient(actor, input), { reason: "payout_recipient_name_exists", statusCode: 409 });
});
