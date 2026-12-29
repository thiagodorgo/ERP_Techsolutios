import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

import { createUsersRouter } from "../src/modules/core-saas/routes/users.routes.js";
import type { ICoreSaasService } from "../src/modules/core-saas/services/core-saas-service.interface.js";
import { CoreSaasError, type AuthenticatedActor, type User, type UserPermissionGrant } from "../src/modules/core-saas/types/core-saas.types.js";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";
import { composeEffectiveScreenPermissions, getUserScreenPresentation, SCREEN_ACCESS_CATALOG } from "../src/modules/navigation/screen-access.registry.js";
import { readUserScreenAccess } from "../src/modules/core-saas/routes/users-screen-access.js";
import { NAVIGATION_REGISTRY } from "../src/modules/navigation/navigation.registry.js";
import type { NavigationItem } from "../src/modules/navigation/navigation.types.js";
import { CANONICAL_MODULE_KEYS } from "../src/modules/platform/platform-modules.service.js";
import { STANDARD_ROLES, resolvePermissionsForRoles } from "../src/modules/core-saas/permissions/catalog.js";

test("C-E1: cada gate individual do catálogo pertence a uma única tela da organização", () => {
  const owners = new Map<string, string>();
  for (const screen of SCREEN_ACCESS_CATALOG.filter(({ id }) => !id.startsWith("platform."))) {
    assert.notEqual(getUserScreenPresentation(screen.id).label, screen.id);
    for (const gate of screen.gatePermissions) {
      assert.ok(!owners.has(gate), `${gate}: ${owners.get(gate)} / ${screen.id}`);
      owners.set(gate, screen.id);
    }
  }
  assert.equal(owners.get("screen:registry.tariffs"), "registry.tariffs");
  assert.equal(owners.get("screen:registry.serviceCatalog"), "registry.serviceCatalog");
});

test("T-E1/2/3/5 · diagnóstico, guarda, ajustes, paridade do menu e 404 fixo", async (t) => {
  const tenantId = "00000000-0000-4000-8000-000000000001";
  const userId = "00000000-0000-4000-8000-000000000002";
  const modules = ["master_data"];
  const roles = ["legacy_management_consultation"] as const;
  const now = new Date();
  const adjustment: UserPermissionGrant = {
    id: "grant", userId, permission: "screen:billing_catalog", effect: "allow", startsAt: now,
    revokedAt: null, expiresAt: null, reason: "Motivo privado", createdAt: now, updatedAt: now,
  };
  let grants: UserPermissionGrant[] = [];
  let status: "active" | "inactive" = "active";
  const service = {
    async getTenantForActor() { return { modules }; },
    async getUserForTenant(id: string, tenant: string) {
      if (id !== userId || tenant !== tenantId) throw new CoreSaasError(404, "NOT_FOUND", "user_not_found", `User not found: ${id}`);
      return { id, tenantId, roles, status };
    },
    async listUserPermissionGrants() { return grants; },
  } as unknown as ICoreSaasService;
  const app = express();
  app.use((req, _, next) => {
    const role = req.get("x-test-role") ?? "tenant_admin";
    req.tenantContext = { userId, tenantId, roles: [role], permissions: [], explicitPermissions: true } as AuthenticatedActor;
    next();
  });
  app.use("/users", createUsersRouter(service));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  if (!server.listening) await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/users`;
  const path = `${base}/${userId}/screen-access`;
  for (const role of ["manager", "auditor", "platform_admin"]) {
    assert.equal((await fetch(path, { headers: { "x-test-role": role } })).status, 403);
  }
  const missing = await fetch(`${base}/00000000-0000-4000-8000-000000000003/screen-access`);
  assert.equal(missing.status, 404);
  const existingContract = await fetch(`${base}/00000000-0000-4000-8000-000000000004/permission-grants`);
  assert.deepEqual(await missing.json(), await existingContract.json());

  for (const allowed of [false, true]) {
    grants = allowed ? [adjustment] : [];
    const response = await fetch(path);
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.deepEqual(Object.keys(payload.data).sort(), ["catalogVersion", "screens", "target"]);
    assert.deepEqual(payload.data.target, { state: "active" });
    const item = payload.data.screens.find(({ screenId }: { screenId: string }) => screenId === "registry.tariffs");
    assert.deepEqual(Object.keys(item).sort(), [
      "adjustable", "adjustment", "adjustmentExpiresAt", "adjustmentId", "blockedByAction", "default", "label", "moduleLabel", "result", "screenId",
    ]);
    assert.equal(item.label, "Tarifas");
    assert.equal(item.moduleLabel, "Cadastros");
    assert.equal(item.default, "closed");
    assert.equal(item.result, allowed ? "open" : "closed");
    const permissions = composeEffectiveScreenPermissions([...resolvePermissionsForRoles(roles), ...grants.map(({ permission }) => permission)], modules, []);
    const menu = getMenuForCurrentUser({ userId, tenantId, roles, permissions, enabledModules: modules });
    assert.equal(menu.some(({ id }) => id === "registry.tariffs"), item.result === "open");
    assert.doesNotMatch(JSON.stringify(payload), /screen:|Motivo privado|relatedEndpoints/);
  }
  grants = [{ ...adjustment, permission: "screen:registry.tariffs", effect: "deny" }, adjustment];
  const denied = await (await fetch(path)).json();
  const item = denied.data.screens.find(({ screenId }: { screenId: string }) => screenId === "registry.tariffs");
  assert.equal(item.adjustment, "disabled");
  assert.equal(item.result, "closed");

  status = "inactive";
  const inactive = await (await fetch(path)).json();
  assert.deepEqual(inactive.data.target, { state: "inactive" });
  assert.ok(inactive.data.screens.every(({ result }: { result: string }) => result === "closed"));
});


test("G3 · diagnóstico e menu nas telas da organização, com a porta web de Serviços", async (t) => {
  const tenantId = "org";
  const userId = "user";
  const screens = SCREEN_ACCESS_CATALOG.filter(({ id }) => !id.startsWith("platform."));
  const app = await readFile(new URL("../frontend/src/App.tsx", import.meta.url), "utf8");
  const routes = new Map(
    app.split(/<Route\b/).flatMap((declaration) => {
      const path = declaration.match(/^\s+path="([^"]+)"/)?.[1];
      if (!path) return [];
      const guards = [...declaration.matchAll(/<PermissionGuard permissions=\{\[([^\]]*)\]\}>/g)]
        .map(([, values]) => [...values!.matchAll(/"([^"]+)"/g)].map(([, key]) => key!));
      const menuPath = declaration.match(/<GovernedMenuRouteGuard path="([^"]+)"/)?.[1]
        ?? (/<TariffsRouteGuard>/.test(declaration) ? path : null);
      const custom = [...declaration.matchAll(/<([A-Z]\w*(?:Guard|Gate))\b/g)]
        .map(([, name]) => name)
        .filter((name) => name !== "PermissionGuard");
      return [[path, { guards, menuPath, custom, redirect: /<Navigate\b/.test(declaration) }] as const];
    }),
  );
  const services = screens.find(({ id }) => id === "registry.serviceCatalog")!;
  assert.equal(routes.get(services.path)?.menuPath, services.path);
  const withoutWebRoute = new Map([
    ["tenant.users", "planned"],
    ["tenant.audit", "backend-ready"],
    ["operations.fieldOperators", "planned"],
    ["logistics.routes", "planned"],
    ["logistics.map", "planned"],
    ["registry.holidays", "backend-ready"],
  ]);
  assert.deepEqual(
    screens.filter(({ path }) => !routes.has(path.split("?")[0]!)).map(({ id }) => id),
    [...withoutWebRoute.keys()],
    "toda entrada sem rota web deve ser classificada",
  );
  for (const [id, status] of withoutWebRoute) {
    assert.equal(NAVIGATION_REGISTRY.find((item) => item.id === id)?.status, status);
  }

  const differences = new Map<string, Set<string>>();
  const record = (screenId: string, contrast: string) => {
    const contrasts = differences.get(screenId) ?? new Set<string>();
    contrasts.add(contrast);
    differences.set(screenId, contrasts);
  };
  const roles = [...new Set([...STANDARD_ROLES.filter((role) => role !== "super_admin"), "field_technician", "legacy_management_consultation"] as const)];
  for (const modules of [[], CANONICAL_MODULE_KEYS]) {
    const service = {
      async getTenantForActor() { return { modules }; },
      async listUserPermissionGrants() { return []; },
    } as unknown as ICoreSaasService;

    for (const role of roles) {
      const target = { id: userId, tenantId, status: "active", roles: [role] } as User;
      const permissions = composeEffectiveScreenPermissions(resolvePermissionsForRoles(target.roles), modules, []);
      const access = new Set(permissions);
      const menu = getMenuForCurrentUser({ userId, tenantId, roles: target.roles, permissions, enabledModules: modules });
      const flattenIds = (items: readonly NavigationItem[]): string[] =>
        items.flatMap(({ id, children }) => [id, ...flattenIds(children ?? [])]);
      const menuIds = new Set(flattenIds(menu));
      const diagnosis = await readUserScreenAccess(service, target);
      assert.deepEqual(diagnosis.screens.map(({ screenId }) => screenId), screens.map(({ id }) => id));

      for (const [index, screen] of screens.entries()) {
        const row = diagnosis.screens[index]!;
        const context = [role, modules.length ? "todos os módulos" : "sem módulos", screen.id].join(" / ");
        const listed = getUserScreenPresentation(screen.id).listedInMenu;
        const visible = menuIds.has(screen.id);
        const individual = screen.gatePermissions.some((key) => access.has(key));
        const routeOnlyAccess = screen.modules.every((key) => modules.includes(key)) &&
          (screen.actionPermissions.length === 0 || screen.actionPermissions.some((key) => access.has(key)));
        assert.equal(row.result, individual && (listed ? visible : routeOnlyAccess) ? "open" : "closed", context);
        assert.equal(row.default, row.result, context);
        assert.equal(row.blockedByAction, individual && row.result === "closed", context);

        const [routePath, query] = screen.path.split("?");
        const route = routes.get(routePath!);
        if (!route) {
          record(screen.id, "sem rota web (" + withoutWebRoute.get(screen.id) + ")");
        } else if (query) {
          record(screen.id, "aba de " + routePath + " (" + query + ")");
        } else if (route.menuPath) {
          assert.equal(route.menuPath, screen.path, context);
          assert.equal(visible, row.result === "open", context);
        } else if (route.redirect || route.custom.length) {
          record(screen.id, route.redirect ? "redirecionamento web" : "guarda própria: " + route.custom.join(", "));
        } else if (modules.length) {
          const webOpen = route.guards.every((alternatives) => alternatives.some((key) => access.has(key)));
          if (webOpen !== (row.result === "open")) record(screen.id, "diverge dos PermissionGuard declarados");
          if (listed && webOpen !== visible) record(screen.id, "menu diverge dos PermissionGuard declarados");
        }

        if (screen.id === services.id) {
          const expected = modules.includes("master_data") && individual
            && access.has("service_catalog:read") && access.has("screen:billing_catalog");
          assert.equal(visible, expected, context);
          assert.equal(row.result, expected ? "open" : "closed", context);
          assert.equal(row.blockedByAction, individual && !expected, context);
        }
      }
    }
  }
  t.diagnostic(screens.length + " telas × " + roles.length + " papéis × 2 configurações de módulos");
  for (const [id, contrasts] of differences) t.diagnostic(id + ": " + [...contrasts].join("; "));
});
