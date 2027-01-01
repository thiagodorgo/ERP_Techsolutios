import assert from "node:assert/strict";
import test from "node:test";

import { PERMISSION_CATALOG } from "../../src/modules/core-saas/permissions/catalog";
import { groupPermissionsByArea, permissionLabel } from "../src/modules/users/pages/AccessProfilesPage";

test("P-LEG-M11-06B-DICIONARIO-PERMISSOES: toda ação canônica tem nome em português", () => {
  const actions = PERMISSION_CATALOG.filter((key) => !key.startsWith("screen:"));
  const missing = actions.filter((key) => !permissionLabel(key));
  assert.deepEqual(missing, [], "ações sem tradução no catálogo atual");
  assert.equal(groupPermissionsByArea(actions).reduce((sum, area) => sum + area.unlabeledCount, 0), 0);
  for (const key of actions) {
    assert.notEqual(permissionLabel(key), key);
    assert.doesNotMatch(permissionLabel(key)!, /[_:]|sem nome|outras ações/i, key);
  }
});

test("recurso ou ação desconhecidos permanecem sem tradução", () => {
  assert.equal(permissionLabel("recurso_futuro:acao_futura"), null);
  assert.equal(permissionLabel("users:acao_futura"), null);
  assert.equal(permissionLabel("recurso_futuro:read"), null);
});
