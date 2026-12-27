import { test } from "node:test";
import assert from "node:assert/strict";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

test("F1 matriz nominal de leitura e gestão", () => {
  for (const [role, keys] of Object.entries(ROLE_PERMISSIONS)) {
    const admin = ["tenant_admin", "super_admin", "platform_admin"].includes(role);
    assert.equal((keys as readonly string[]).includes("provider_connections:read"), admin || role === "auditor", role);
    assert.equal((keys as readonly string[]).includes("provider_connections:manage"), admin, role);
  }
});
