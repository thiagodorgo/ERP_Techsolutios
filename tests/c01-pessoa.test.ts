import assert from "node:assert/strict";
import test from "node:test";
import { buildIndividualGrantPolicy } from "../src/modules/core-saas/permissions/individual-grant-policy.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";

for (const mode of ["view", "use"] as const) {
  test(`C01-2 · política ${mode} chega como ações efetivas ao destinatário`, async () => {
    const now = new Date("2027-01-01T08:00:00Z");
    const actor: AuthenticatedActor = { tenantId: "organization", userId: "author", roles: ["tenant_admin"],
      permissions: ["users.manage", "screen:inventory.items", "inventory_items:read", "inventory_items:create"] };
    const accessPolicy = buildIndividualGrantPolicy({ tenantId: actor.tenantId, userId: "recipient",
      permission: "screen:inventory.items", effect: "allow", accessMode: mode,
      reason: "Acesso individual de teste", expiresAt: new Date("2090-01-01") }, actor, false);
    assert.ok(accessPolicy);
    const resolver = new PersistentAuthorizationService(
      { async listByUserForTenant() { return [{ role: { id: "reader-role", key: "viewer" } }]; } },
      { async listPermissionsByRoleId() { return []; } },
      { async findStatusForTenant() { return { status: "active" }; } },
      { async listByUserForTenant() { return [{ permission: { key: "screen:inventory.items" }, effect: "allow",
        starts_at: new Date("2026-12-31"), expires_at: new Date("2090-01-01"), revoked_at: null, access_policy: accessPolicy }]; } },
      () => now,
    );
    const result = await resolver.resolveForActor({ tenantId: actor.tenantId, userId: "recipient" });
    assert.ok(result.permissions.includes("inventory_items:read"));
    assert.equal(result.permissions.includes("inventory_items:create"), mode === "use");
    assert.ok(!result.permissions.includes("inventory_items:update"), "ações não concedidas permanecem ausentes");
  });
}
