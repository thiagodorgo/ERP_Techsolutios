import assert from "node:assert/strict";
import test from "node:test";
import { FLEET_PROFILE_DEFAULTS, restrictFleetToReach } from "../src/modules/core-saas/permissions/fleet-profile-policy.js";
import { classifyYardArea } from "../src/modules/navigation/yard-areas.js";

test("T-E1 extrato sem origem de pátio permanece fechado para alcance limitado", () => {
  for (const role of ["tenant_admin", "finance", "auditor"]) {
    const scoped = restrictFleetToReach(FLEET_PROFILE_DEFAULTS[role]!, false);
    for (const key of ["screen:fleet.statement", "screen:fleet.statementDetail", "professional_statements:read"])
      assert.equal(scoped.includes(key), false, `${role}: ${key}`);
    const whole = restrictFleetToReach(FLEET_PROFILE_DEFAULTS[role]!, true);
    assert.ok(whole.includes("screen:fleet.statement"), role);
  }
});

test("T-E2 lista e detalhe do Extrato mantêm o portão fechado", () => {
  for (const path of ["/professional-statements", "/professional-statements/group"]) {
    assert.equal(classifyYardArea("GET", path)?.class, "FECHADA", path);
  }
});
