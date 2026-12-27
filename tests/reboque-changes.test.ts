import assert from "node:assert/strict";
import test from "node:test";
import { reboqueChanges } from "../frontend/src/modules/fleet/reboques/reboques.changes.js";

test("alteração da validade envia a data que foi lida", () => {
  const original = { plate: "AAA1A11", kind: "RAMPA", isActive: true, supplierId: "s1", yardId: "y1", authorizedUntil: "2099-01-10T23:59:59.999-03:00" } as any;
  const next = { ...original, authorizedUntil: "2099-02-12" };
  assert.deepEqual(reboqueChanges(next, original, "2099-01-10"), { authorizedUntil: "2099-02-12", expectedAuthorizedUntil: "2099-01-10" });
  assert.deepEqual(reboqueChanges({ ...next, authorizedUntil: "2099-01-10" }, original, "2099-01-10"), {});
});
