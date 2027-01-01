import assert from "node:assert/strict";
import test from "node:test";

import { FLEET_PROFILE_DEFAULTS } from "../src/modules/core-saas/permissions/fleet-profile-policy.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";

// O padrão aprovado da Frota (D-DONO-0101-FROTA-TABELA-APROVADA) acompanha o papel, com ou sem linha gravada.
const withFleet = (...keys: readonly string[]) => [...new Set([...keys, ...FLEET_PROFILE_DEFAULTS.operator!])].sort();

type Grant = { effect: "allow" | "deny"; key: string };

async function resolve(keys: readonly string[], grants: readonly Grant[] = []) {
  const service = new PersistentAuthorizationService(
    { listByUserForTenant: async () => [{ role: { id: "operator-role", key: "operator" } }] },
    { listPermissionsByRoleId: async () => keys.map((key) => ({ permission: { key } })) },
    { findStatusForTenant: async () => ({ status: "active" }) },
    { listByUserForTenant: async () => grants.map(({ effect, key }) => ({
      effect, permission: { key }, starts_at: new Date("2026-01-01T00:00:00Z"),
      expires_at: null, revoked_at: null,
    })) },
    () => new Date("2027-01-01T00:00:00Z"),
  );
  return service.resolveForActor({ tenantId: "organization", userId: "operator" });
}

test("T-PREG-07: grafias divergentes do papel são descartadas, sem ganhar validade por normalização", async () => {
  const result = await resolve(["work_orders:read", " WORK_ORDERS:READ ", "Work_Orders:Read"]);
  assert.deepEqual(result.permissions, withFleet("work_orders:read"));
  assert.deepEqual((await resolve(["WORK_ORDERS:READ"])).permissions, withFleet());
});

test("T-PREG-08: allow e deny com grafia divergente não poluem o resultado nem viram concessão", async () => {
  const result = await resolve(["work_orders:read"], [
    { effect: "allow", key: " INVENTORY_ITEMS:READ " },
    { effect: "deny", key: " WORK_ORDERS:READ " },
  ]);
  assert.deepEqual(result.permissions, withFleet("work_orders:read"));
  assert.deepEqual(result.deniedPermissions, []);
});

test("T-PREG-09: concessões canônicas continuam funcionando e deny continua vencendo", async () => {
  const result = await resolve(["work_orders:read"], [
    { effect: "allow", key: "inventory_items:read" },
    { effect: "allow", key: "work_orders:read" },
    { effect: "deny", key: "work_orders:read" },
  ]);
  assert.deepEqual(result.permissions, withFleet("inventory_items:read"));
  assert.deepEqual(result.deniedPermissions, ["work_orders:read"]);
  assert.deepEqual(result.roles, ["operator"]);
});
