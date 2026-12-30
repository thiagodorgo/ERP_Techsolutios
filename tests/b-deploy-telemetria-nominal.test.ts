import assert from "node:assert/strict";
import test from "node:test";
import { isValidPermission, ROLE_PERMISSIONS, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";
import { LOCATION_SCREEN_KEYS } from "../src/modules/core-saas/permissions/fleet-grant-authority.js";
import { LEGACY_ACCESS_ROLE_KEYS, LEGACY_ACCESS_ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/legacy-access.catalog.js";
import { legacyUserPermissionSheet } from "../src/modules/legacy-import/legacy-user-reconciliation.js";
import { LegacyUserReactivationRepository } from "../src/modules/legacy-import/legacy-user-reactivation.repository.js";
import { deriveScreenPermissions } from "../src/modules/navigation/screen-access.registry.js";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";

const keys = ["screen:telemetry.rastreamento", "screen:telemetry.quilometragem"];
test("F8: telas de localização não são herdadas por nenhum papel", () => {
  for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
    for (const key of keys) assert.equal(permissions.includes(key as never), false, `${role}: ${key}`);
  }
});
test("F8: papéis legados não sugerem telas de localização, e as chaves seguem válidas no catálogo", () => {
  assert.deepEqual([...LOCATION_SCREEN_KEYS], keys);
  for (const [role, permissions] of Object.entries(LEGACY_ACCESS_ROLE_PERMISSIONS)) {
    for (const key of keys) assert.equal(permissions.includes(key), false, `${role}: ${key}`);
  }
  for (const key of keys) assert.equal(isValidPermission(key), true, key);
});
test("F8: ficha da conciliação não lista telas de localização, nem as já gravadas na conta", () => {
  const { permissions } = legacyUserPermissionSheet({
    sourceKey: "1", mappedRoleKeys: LEGACY_ACCESS_ROLE_KEYS, mappedPermissionKeys: [...keys, "payables:read"], withheldCapabilities: [],
  } as never);
  assert.ok(permissions.includes("payables:read"));
  for (const key of keys) assert.equal(permissions.includes(key), false, key);
});
test("F8: ficha de reativação não mostra nem aprova telas de localização já gravadas", async () => {
  const [tenantId, userId, id, yardId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  let writes = 0;
  const write = async () => { writes++; return { id: randomUUID(), count: 1 }; };
  const account = {
    id, user_id: null, status: "blocked_historical", normalized_email: "historical@example.invalid",
    import_batch: { dry_run: false }, historical_record: { payload: { us_autoridade: 0, us_nome: "Pessoa sintética" } },
    mapped_role_keys: ["legacy_yard_operator"], mapped_permission_keys: keys, withheld_capabilities: [],
    organization_mapping_version: "org-v1", permission_mapping_version: "map-v1", permission_mapping_issue: null,
  };
  const tx = {
    $executeRaw: async () => 0,
    legacyUserReconciliation: { findFirst: async () => account, update: write },
    user: { findFirst: async () => ({ id: userId }), findMany: async () => [], create: write, updateMany: write },
    role: { findMany: async () => [{ id: "papel", key: "legacy_yard_operator", role_permissions: [] }] },
    yard: { findMany: async () => [{ id: yardId, name: "Pátio sintético" }] },
    permission: { findMany: async ({ where }: { where: { key: { in: string[] } } }) => where.key.in.map((key) => ({ id: key, key })) },
    userRoleAssignment: { createMany: write }, userPermissionGrant: { createMany: write }, userAccessScope: { createMany: write },
    auditLog: { findFirst: async () => null, create: write },
  };
  const client = { $transaction: async (operation: (client: typeof tx) => unknown) => operation(tx) };
  const repository = new LegacyUserReactivationRepository(client as never);
  const sheet = await repository.readSheet(tenantId, id);
  assert.equal(sheet.canApprove, true);
  for (const key of keys) assert.equal((sheet.permissions as string[]).includes(key), false, key);
  const decided = sheet.permissions.map((key) => ({ key: key as string, decision: "approved" as const }));
  const extra = keys.map((key) => ({ key, decision: "approved" as const }));
  await assert.rejects(repository.approve({ tenantId, userId }, id, {
    version: sheet.version, reason: "Revisão sintética", yardIds: [yardId], permissions: [...decided, ...extra],
  }), { reason: "legacy_user_permission_review_incomplete" });
  assert.equal(writes, 0);
});
test("F8: ação e módulos não derivam liberação nominal", () => {
  const derived = deriveScreenPermissions(["telemetry:read"], ["vehicles", "telemetry"]);
  for (const key of keys) assert.equal(derived.includes(key), false, key);
});
test("F8: menu oculta as duas telas sem concessão nominal", () => {
  const menu = getMenuForCurrentUser({ tenantId: "synthetic", roles: ["manager"], permissions: ["telemetry:read"], enabledModules: ["vehicles", "telemetry"] });
  assert.equal(JSON.stringify(menu).includes('"id":"telemetry.rastreamento"'), false);
  assert.equal(JSON.stringify(menu).includes('"id":"telemetry.quilometragem"'), false);
});

import { organizationShowsVehicles } from "../src/modules/field-location/vehicle-position-access.js";
import { createTelemetryRouter } from "../src/modules/telemetry/telemetry.routes.js";
import type { Request, Response, NextFunction } from "express";
import { randomUUID } from "node:crypto";

test("F8: contratação consulta organização e assinatura no mesmo contexto", async () => {
  const tenantId = randomUUID();
  let modules = ["vehicles", "telemetry"];
  let subscription: { addons: { id: string }[] } | null = null;
  let broken = false;
  const client = { $transaction: async (work: (tx: unknown) => unknown) => work({
    $executeRaw: async (_sql: unknown, tenant: string) => { assert.equal(tenant, tenantId); },
    tenant: { findUnique: async (args: { where: { id: string } }) => {
      assert.equal(args.where.id, tenantId); if (broken) throw Error("unavailable"); return { modules };
    } },
    tenantSubscription: { findFirst: async (args: { where: { tenant_id: string }; select: { addons: { where: { tenant_id: string } } } }) => {
      assert.equal(args.where.tenant_id, tenantId); assert.equal(args.select.addons.where.tenant_id, tenantId); return subscription;
    } },
  }) };
  const enabled = () => organizationShowsVehicles(tenantId, { prisma: client as never });
  assert.equal(await enabled(), true);
  subscription = { addons: [] }; assert.equal(await enabled(), false);
  subscription = { addons: [{ id: "synthetic" }] }; assert.equal(await enabled(), true);
  for (const absent of ["vehicles", "telemetry"]) { modules = ["vehicles", "telemetry"].filter((m) => m !== absent); assert.equal(await enabled(), false); }
  modules = ["vehicles", "telemetry"]; broken = true; assert.equal(await enabled(), false);
});

for (const path of ["/telemetry/track", "/telemetry/km"]) {
  test(`F8: ${path} recusa contratação ausente e erro antes do controlador`, async () => {
    const tenantId = randomUUID();
    for (const outcome of [false, true, "error"]) {
      const router = createTelemetryRouter(undefined, async (tenant) => { assert.equal(tenant, tenantId); if (outcome === "error") throw Error("unavailable"); return outcome === true; });
      const route = router.stack.find((layer) => layer.route?.path === path)?.route;
      assert.ok(route);
      let status = 0, reason = "", next = 0;
      const response = { status(code: number) { status = code; return this; }, json(body: { error: { reason: string } }) { reason = body.error.reason; } };
      await route.stack[2].handle({ tenantContext: { tenantId } } as unknown as Request, response as unknown as Response, (() => { next++; }) as NextFunction);
      assert.equal(next, outcome === true ? 1 : 0);
      if (outcome !== true) { assert.equal(status, 403); assert.equal(reason, "tracking_not_contracted"); }
    }
  });
}

test("F8: a liberação nominal continua abrindo as telas de localização, só para quem a recebeu", async () => {
  for (const key of ["super_admin", "platform_admin", "tenant_admin", "manager", "legacy_yard_operator"]) {
    for (const granted of [true, false]) {
      const service = new PersistentAuthorizationService(
        { listByUserForTenant: async () => [{ role: { id: key, key } }] },
        { listPermissionsByRoleId: async () => ROLE_PERMISSIONS[key as Role].map((permission) => ({ permission: { key: permission } })) },
        { findStatusForTenant: async () => ({ status: "active" }) },
        { listByUserForTenant: async () => (granted ? keys : []).map((permission) => ({
          effect: "allow" as const, starts_at: new Date("2026-01-01T00:00:00Z"), expires_at: null, revoked_at: null, permission: { key: permission },
        })) },
        () => new Date("2026-12-20T12:00:00Z"),
        async () => ["vehicles", "telemetry"],
      );
      const { permissions } = await service.resolveForActor({ tenantId: randomUUID(), userId: randomUUID() });
      for (const permission of keys) assert.equal((permissions as readonly string[]).includes(permission), granted, `${key} ${permission}`);
    }
  }
});
