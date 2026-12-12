import assert from "node:assert/strict";
import test from "node:test";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

test("T-403-REV: estorno fica bloqueado para administradores de plataforma", () => {
  for (const role of ["super_admin", "platform_admin"] as const) {
    assert.equal(
      ROLE_PERMISSIONS[role].includes("financial_entries:reverse" as never),
      false,
      `${role} ainda herdou financial_entries:reverse`,
    );
  }
  assert.equal(ROLE_PERMISSIONS.tenant_admin.includes("financial_entries:reverse" as never), true);
  assert.equal(ROLE_PERMISSIONS.finance.includes("financial_entries:reverse" as never), true);
});
