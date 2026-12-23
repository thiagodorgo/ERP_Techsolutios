import assert from "node:assert/strict";
import test from "node:test";

import { buildSidebarNav, computeHiddenNavPaths } from "../src/layouts/appSidebarNav.js";
import { getGovernedNavigationPaths, getMenuForCurrentUser } from "../../src/modules/navigation/navigation.service.js";

const PATH = "/legacy-archive";
const INDIVIDUAL_GRANT = ["legacy_archive:read", "legacy_archive:read_people", "users.read"] as const;

function legacyArchiveVisible(
  backendRole: string,
  frontendRole: string,
  permissions: readonly string[],
): boolean {
  const menu = getMenuForCurrentUser({
    userId: "user-synthetic",
    tenantId: "tenant-synthetic",
    roles: [backendRole],
    permissions,
    enabledModules: ["patios"],
  });
  const hidden = computeHiddenNavPaths(menu, getGovernedNavigationPaths());
  return buildSidebarNav([frontendRole], hidden)
    .flatMap((group) => group.items)
    .some((item) => item.path === PATH);
}

test("G-01 concessão individual mantém /legacy-archive visível no menu governado e na sidebar real", () => {
  assert.equal(legacyArchiveVisible("tenant_admin", "Administrador", INDIVIDUAL_GRANT), true);
  assert.equal(legacyArchiveVisible("operator", "Operador Logistico", INDIVIDUAL_GRANT), true);

  assert.equal(legacyArchiveVisible("operator", "Operador Logistico", ["legacy_archive:read_yard"]), true);
  for (const missing of INDIVIDUAL_GRANT) {
    assert.equal(
      legacyArchiveVisible("operator", "Operador Logistico", INDIVIDUAL_GRANT.filter((permission) => permission !== missing)),
      false,
      `a concessão individual exige ${missing}`,
    );
  }

  assert.equal(legacyArchiveVisible("platform_admin", "Administrador", INDIVIDUAL_GRANT), false);
  assert.equal(legacyArchiveVisible("super_admin", "Administrador", ["legacy_archive:read_yard"]), false);
});
