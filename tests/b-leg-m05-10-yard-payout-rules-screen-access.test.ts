import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { PERMISSION_CATALOG, ROLE_PERMISSIONS, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";
import { SCREEN_ACCESS_CATALOG } from "../src/modules/navigation/screen-access.registry.js";

// B-LEG-M05-10 — quem vê a seção "Repasse do pátio": só o administrador da organização e o financeiro (Q14).
const SECTION = "screen:patios.yardPayoutRules";
const ALLOWED = ["finance", "tenant_admin"];
const ROLES = Object.keys(ROLE_PERMISSIONS) as Role[];
const ALL_MODULES = [...new Set(SCREEN_ACCESS_CATALOG.flatMap((entry) => entry.modules))];

/** O que a pessoa recebe de fato: papéis gravados mais a derivação de telas, com todos os módulos ligados. */
async function effective(role: Role): Promise<readonly string[]> {
  const service = new PersistentAuthorizationService(
    { listByUserForTenant: async () => [{ role: { id: role, key: role } }] },
    { listPermissionsByRoleId: async () => (ROLE_PERMISSIONS[role] as readonly string[]).map((key) => ({ permission: { key } })) },
    { findStatusForTenant: async () => ({ status: "active" }) },
    { listByUserForTenant: async () => [] },
    () => new Date("2026-12-27T12:00:00.000Z"),
    async () => ALL_MODULES,
  );
  return (await service.resolveForActor({ tenantId: randomUUID(), userId: randomUUID() })).permissions as readonly string[];
}

test("a matriz efetiva dá a seção só ao administrador da organização e ao financeiro", async () => {
  assert.ok((PERMISSION_CATALOG as readonly string[]).includes(SECTION));
  assert.ok(ALL_MODULES.length > 0);
  const holders: string[] = [];
  for (const role of ROLES) if ((await effective(role)).includes(SECTION)) holders.push(role);
  assert.deepEqual(holders.sort(), ALLOWED);
  for (const role of ["manager", "auditor", "super_admin", "platform_admin"] as const) assert.ok(ROLES.includes(role) && !holders.includes(role));
});

test("quem vê a seção também lê e gerencia a regra", async () => {
  for (const role of ALLOWED as Role[]) {
    const permissions = await effective(role);
    for (const key of ["payouts:read", "payouts:manage_rules"]) assert.ok(permissions.includes(key), `${role} sem ${key}`);
  }
});

test("é seção da ficha do pátio: fica fora do registro de telas", () => {
  assert.ok(!SCREEN_ACCESS_CATALOG.some((entry) => entry.permission === SECTION || (entry.gatePermissions as readonly string[]).includes(SECTION)));
});
