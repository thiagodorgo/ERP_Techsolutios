import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_ADMIN_PERMISSIONS, PERMISSION_CATALOG, ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

test("compartilhamento de cotação segue a tabela aprovada: só o gestor do grupo opera cotações", () => {
  const key = "purchase_quotes:share";
  assert.ok((PERMISSION_CATALOG as readonly string[]).includes(key));
  assert.equal((DEFAULT_ADMIN_PERMISSIONS as readonly string[]).includes(key), false);
  for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
    assert.equal((permissions as readonly string[]).includes(key), role === "tenant_admin", role);
  }
});
