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
const hasLocationDefault = (role: string, screen: string): boolean =>
  (screen === keys[0]
    ? ["tenant_admin", "manager", "operator", "field_dispatcher", "auditor"]
    : ["tenant_admin", "manager", "auditor"]).includes(role);
test("F8 / decisão 01/01: localização segue exatamente os perfis aprovados", () => {
  for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
    for (const key of keys) assert.equal(permissions.includes(key as never), hasLocationDefault(role, key), `${role}: ${key}`);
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

test("F8: a liberação nominal continua complementando os padrões aprovados", async () => {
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
        async () => ({ organizationWide: true }),
      );
      const { permissions } = await service.resolveForActor({ tenantId: randomUUID(), userId: randomUUID() });
      for (const permission of keys) assert.equal((permissions as readonly string[]).includes(permission), granted || hasLocationDefault(key, permission), `${key} ${permission}`);
    }
  }
});

// CA-28 / T-28: execute os handlers reais da rota em ordem, incluindo os dois
// portões RBAC e o controlador. O contexto vem do resolvedor de permissões;
// o login e a persistência ficam no teste da janela, não são simulados aqui.
import type { Permission } from "../src/modules/core-saas/permissions/catalog.js";
import type { TelemetryService } from "../src/modules/telemetry/telemetry.service.js";

const locationRoutes = [
  { path: "/telemetry/track", screen: "screen:telemetry.rastreamento" },
  { path: "/telemetry/km", screen: "screen:telemetry.quilometragem" },
] as const;

type RouteOutcome = { status: number; body?: { data?: unknown; error?: { reason: string } } };
async function runLocationRoute(
  path: string,
  context: { tenantId: string; userId: string; roles: Role[]; permissions: readonly Permission[] },
  showsVehicles: (tenantId: string) => Promise<boolean>,
) {
  let reads = 0;
  const read = async () => { reads++; return []; };
  const service = { getTrack: read, getKm: read, getAccess: read, getRefusals: read, getDevices: read };
  const router = createTelemetryRouter(async () => service as unknown as TelemetryService, showsVehicles);
  const route = router.stack.find((layer) => layer.route?.path === path)?.route;
  assert.ok(route, path);
  const outcome: RouteOutcome = { status: 200 };
  const response = {
    status(value: number) { outcome.status = value; return this; },
    json(body: RouteOutcome["body"]) { outcome.body = body; return this; },
  } as unknown as Response;
  const request = {
    method: "GET", baseUrl: "/api/v1", path, originalUrl: `/api/v1${path}`,
    route, tenantContext: context, query: {},
  } as unknown as Request;
  for (const layer of route.stack) {
    let continued = false;
    await layer.handle(request, response, ((error?: unknown) => {
      assert.equal(error, undefined);
      continued = true;
    }) as NextFunction);
    if (!continued) break;
  }
  return { ...outcome, reads };
}

for (const role of ["tenant_admin", "manager", "field_dispatcher", "auditor"] as const) {
  for (const { path, screen } of locationRoutes) {
    test(`T-28 / CA-28: ${role} ${path}, oito combinações de Frota, contrato e liberação`, async () => {
      const tenantId = randomUUID();
      const userId = randomUUID();
      for (const fleet of [false, true]) {
        for (const contracted of [false, true]) {
          for (const granted of [false, true]) {
            const authorization = new PersistentAuthorizationService(
              { listByUserForTenant: async () => [{ role: { id: role, key: role } }] },
              { listPermissionsByRoleId: async () => ROLE_PERMISSIONS[role].map((permission) => ({ permission: { key: permission } })) },
              { findStatusForTenant: async () => ({ status: "active" }) },
              { listByUserForTenant: async () => granted ? [{
                effect: "allow" as const, starts_at: new Date("2026-01-01T00:00:00Z"),
                expires_at: null, revoked_at: null, permission: { key: screen },
              }] : [] },
              () => new Date("2027-01-01T00:00:00Z"),
              async () => ["vehicles", "telemetry"],
              async () => ({ organizationWide: true }),
            );
            const resolved = await authorization.resolveForActor({ tenantId, userId });
            const context = { tenantId, userId, roles: [role], permissions: resolved.permissions };
            const result = await runLocationRoute(path, context, async (tenant) => {
              assert.equal(tenant, tenantId);
              return fleet && contracted;
            });
            const permitted = granted || hasLocationDefault(role, screen);
            const opens = fleet && contracted && permitted;
            const label = JSON.stringify({ fleet, contracted, granted });
            assert.equal(result.status, opens ? 200 : 403, label);
            assert.equal(result.reads, opens ? 1 : 0, label);
            if (opens) assert.deepEqual(result.body, { data: [] });
            else assert.equal(result.body?.error?.reason, permitted ? "tracking_not_contracted" : "permission_required", label);
          }
        }
      }
    });
  }
}

test("T-28 / CA-28: liberação é de uma tela; ação continua obrigatória e leitura indisponível fecha", async () => {
  for (const { path, screen } of locationRoutes) {
    const other = keys.find((key) => key !== screen)! as Permission;
    const context = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"] as Role[], permissions: ["telemetry:read", other] as Permission[] };
    const notGranted = await runLocationRoute(path, context, async () => true);
    assert.equal(notGranted.status, 403);
    assert.equal(notGranted.reads, 0);
    assert.equal(notGranted.body?.error?.reason, "permission_required");
    const withoutAction = await runLocationRoute(path, { ...context, permissions: [screen] }, async () => true);
    assert.equal(withoutAction.status, 403);
    assert.equal(withoutAction.reads, 0);
    const unavailable = await runLocationRoute(path, { ...context, permissions: ["telemetry:read", screen] }, async () => { throw Error("unavailable"); });
    assert.equal(unavailable.status, 403);
    assert.equal(unavailable.reads, 0);
    assert.equal(unavailable.body?.error?.reason, "tracking_not_contracted");
  }
});

test("T-28 / CA-28: Acessos, Recusas e Dispositivos mantêm leitura sem contratação ou liberação nominal", async () => {
  const context = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"] as Role[], permissions: ["telemetry:read"] as Permission[] };
  for (const path of ["/telemetry/access", "/telemetry/refusals", "/telemetry/devices"]) {
    let contractReads = 0;
    const result = await runLocationRoute(path, context, async () => { contractReads++; return false; });
    assert.equal(result.status, 200, path);
    assert.equal(result.reads, 1, path);
    assert.equal(contractReads, 0, path);
    assert.deepEqual(result.body, { data: [] });
  }
});

import { createNavigationRouter } from "../src/modules/navigation/navigation.routes.js";

test("T-28 / CA-28: menu e metadados ocultam a tela sem módulo, contrato ou liberação", async () => {
  const tenantId = randomUUID();
  const userId = randomUUID();
  for (const modules of [["vehicles", "telemetry"], ["vehicles"], ["telemetry"], []]) {
    for (const contracted of [false, true, "unavailable"] as const) {
      for (const screen of [undefined, ...keys]) {
        const permissions = ["telemetry:read", ...(screen ? [screen] : [])];
        const router = createNavigationRouter({ getTenantForActor: async () => ({ modules }) } as never, {
          showsVehicles: async (tenant) => {
            assert.equal(tenant, tenantId);
            if (contracted === "unavailable") throw Error("unavailable");
            return contracted;
          },
        });
        const route = router.stack.find((layer) => layer.route?.path === "/menu")?.route;
        assert.ok(route);
        let status = 0;
        let body: { data: unknown; metadata: { allowedScreenPermissions: string[]; allowedScreenIds: string[] } } | undefined;
        const request = {
          actor: { tenantId, userId, roles: ["manager"], authType: "jwt" },
          tenantContext: { tenantId, userId, roles: ["manager"], permissions }, query: {},
        } as unknown as Request;
        const response = {
          status(code: number) { status = code; return this; },
          json(value: typeof body) { body = value; },
        } as unknown as Response;
        await route.stack[0].handle(request, response, (() => {}) as NextFunction);
        assert.equal(status, 200);
        assert.ok(body);
        for (const key of keys) {
          const visible = contracted === true && modules.includes("vehicles") && modules.includes("telemetry") && screen === key;
          const id = key.replace("screen:", "");
          assert.equal(JSON.stringify(body.data).includes(`"id":"${id}"`), visible, `${modules} ${contracted} ${screen} ${key}`);
          assert.equal(body.metadata.allowedScreenIds.includes(id), visible);
          // O gate contratual remove as permissões; o gate por módulo governa os ids/menu.
          assert.equal(body.metadata.allowedScreenPermissions.includes(key), contracted === true && screen === key);
        }
      }
    }
  }
});

test("T-28 / CA-28: contrato considera início/fim da assinatura e do adicional de rastreamento", async () => {
  const tenantId = randomUUID();
  const now = new Date("2027-01-01T00:00:00Z");
  const validAt = { valid_from: { lte: now }, OR: [{ valid_to: null }, { valid_to: { gt: now } }] };
  for (const subscription of [null, { addons: [] }, { addons: [{ id: "tracking" }] }]) {
    const client = { $transaction: async (work: (tx: unknown) => unknown) => work({
      $executeRaw: async () => 0,
      tenant: { findUnique: async () => ({ modules: ["vehicles", "telemetry"] }) },
      tenantSubscription: { findFirst: async (args: unknown) => {
        assert.deepEqual(args, {
          where: { tenant_id: tenantId, ...validAt }, orderBy: { valid_from: "desc" },
          select: { addons: {
            where: { tenant_id: tenantId, ...validAt, plan: { kind: "addon_tracking" } },
            select: { id: true }, take: 1,
          } },
        });
        return subscription;
      } },
    }) };
    assert.equal(await organizationShowsVehicles(tenantId, { prisma: client as never, now }), subscription === null || subscription.addons.length > 0);
  }
});
