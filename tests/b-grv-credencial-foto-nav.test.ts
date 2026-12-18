import assert from "node:assert/strict";
import test from "node:test";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { AUTHORITY_CREDENTIAL_PERMISSIONS } from "../src/modules/authority/authority-credential.routes.js";
import { NAVIGATION_REGISTRY } from "../src/modules/navigation/navigation.registry.js";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";

const PATH = "/cadastros/credenciais-autoridade";

test("GRV-CRED-02 item do menu do servidor exige exatamente AUTHORITY_CREDENTIAL_PERMISSIONS.manage; manager não recebe, tenant_admin recebe", () => {
  const item = NAVIGATION_REGISTRY.find((entry) => entry.id === "registry.authorityCredentials");
  assert.ok(item);
  assert.equal(item.path, PATH);
  assert.deepEqual(item.requiredPermissions, [AUTHORITY_CREDENTIAL_PERMISSIONS.manage]);
  assert.equal(item.requiredScreenPermissions, undefined);
  assert.equal(ROLE_PERMISSIONS.manager.includes(AUTHORITY_CREDENTIAL_PERMISSIONS.manage), false);
  assert.equal(ROLE_PERMISSIONS.tenant_admin.includes(AUTHORITY_CREDENTIAL_PERMISSIONS.manage), true);

  const menu = (role: keyof typeof ROLE_PERMISSIONS) => getMenuForCurrentUser({
    tenantId: "11111111-1111-1111-1111-111111111111",
    roles: [role],
    permissions: ROLE_PERMISSIONS[role],
    enabledModules: ["patios"],
  }).map((entry) => entry.path);
  assert.equal(menu("manager").includes(PATH), false);
  assert.equal(menu("tenant_admin").includes(PATH), true);
});
