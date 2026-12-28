import test from "node:test";
import assert from "node:assert/strict";
import { deliverReviews } from "../src/modules/impound-payments/impound-payment.recovery.notice.js";

test("T-REC-AVISO-MEM: retoma sem público e deduplica por classe e destinatário", async () => {
  const sent = new Set<string>();
  const reviews = [{ intentId: "ref", yardId: "yard", reason: "event_unproven" }];
  const users = [{ id: "a", status: "inactive", roles: ["finance"] },
    { id: "b", status: "active", roles: ["legacy_finance"] },
    { id: "c", status: "active", roles: ["operator"] }];
  const tick = () => deliverReviews("org", reviews, users, async id => id !== "b",
    async notice => { sent.add(notice.idempotencyKey + ":" + notice.recipientUserId); });
  await tick();
  assert.equal(sent.size, 0);
  users[0].status = "active";
  await tick();
  await tick();
  assert.deepEqual([...sent], ["patio_review:ref:event_unproven:a"]);
  reviews[0].reason = "event_outside_retention";
  await tick();
  assert.equal(sent.size, 2);
});
