import assert from "node:assert/strict";
import test from "node:test";

import { FLEET_ACCESS_SCREENS, fleetScreenLabel } from "../frontend/src/modules/platform/platform-fleet-access.service.js";
import { PLATFORM_ONLY_SCREEN_KEYS } from "../src/modules/core-saas/permissions/fleet-grant-authority.js";

test("CONF-5 ajuste nominal oferece todas as telas governadas pelo servidor, inclusive Cotações", () => {
  assert.deepEqual(FLEET_ACCESS_SCREENS.map(screen => screen.key).sort(), [...PLATFORM_ONLY_SCREEN_KEYS].sort());
  assert.equal(fleetScreenLabel("screen:fleet.purchase-quotes"), "Cotações");
});
