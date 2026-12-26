import assert from "node:assert/strict";
import test from "node:test";
import { isPayoutPlatformIdentity } from "../src/modules/payouts/payout-platform-identity.js";

test("portão tenant recusa qualquer identidade de plataforma", () => {
  assert.equal(isPayoutPlatformIdentity(["tenant_admin", "platform_admin"]), true);
  assert.equal(isPayoutPlatformIdentity(["super_admin"]), true);
  assert.equal(isPayoutPlatformIdentity(["tenant_admin", "finance"]), false);
});
