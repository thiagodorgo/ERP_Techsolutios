import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

import { createUsersRouter } from "../src/modules/core-saas/routes/users.routes.js";
import type { ICoreSaasService } from "../src/modules/core-saas/services/core-saas-service.interface.js";
import { CoreSaasError, type AuthenticatedActor, type User, type UserPermissionGrant } from "../src/modules/core-saas/types/core-saas.types.js";
import { getGovernedNavigationPaths, getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";
import { composeEffectiveScreenPermissions, getUserScreenPresentation, SCREEN_ACCESS_CATALOG } from "../src/modules/navigation/screen-access.registry.js";
import { readUserScreenAccess } from "../src/modules/core-saas/routes/users-screen-access.js";
import { NAVIGATION_REGISTRY } from "../src/modules/navigation/navigation.registry.js";
import type { NavigationItem } from "../src/modules/navigation/navigation.types.js";
import { CANONICAL_MODULE_KEYS } from "../src/modules/platform/platform-modules.service.js";
import { STANDARD_ROLES, resolvePermissionsForRoles } from "../src/modules/core-saas/permissions/catalog.js";
import { canAccessGovernedMenuPath } from "../frontend/src/modules/navigation/report-navigation.access.js";
import { buildDashboardKpiDetail } from "../frontend/src/modules/dashboard/dashboard-kpi-detail.js";
import { emptyTimeseries } from "../frontend/src/modules/dashboard/work-order-timeseries.types.js";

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


// Passivo de E-b.2 medido em eb0199680. Para guardas inline com todos os módulos,
// as chaves registram diagnóstico/menu/rota (1 = aberto, 0 = fechado, - = sem item de menu).
// Cada valor nomeia todos os papéis com aquela diferença, em ordem alfabética.
const knownInlineDifferences: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  // Menu da Logística é planejado e usa logistics:read; a rota usa logistics:dispatch.
  "logistics.dashboard": { 110: "tenant_admin" },
  // O núcleo abre no menu; a rota aceita dashboard:read ou dashboard:view sem gate individual.
  "tenant.dashboard": { "011": "field_dispatcher field_technician manager technician viewer" },
  // A rota aceita também tenant.manage ou tenant:manage e dispensa gate individual.
  "tenant.settings": { "011": "manager" },
  // billing:read abre menu e rota; o catálogo sem módulo não deriva o gate individual.
  "tenant.billing": { "011": "manager" },
  // Menu do núcleo sem ação; a rota exige users.read ou users:read.
  "tenant.usersWeb": { "011": "manager viewer", "010": "field_dispatcher field_technician technician" },
  // Menu do núcleo sem ação; a rota exige leitura de auditoria.
  "tenant.userAccess": { 110: "legacy_management_consultation", "011": "manager", "010": "field_dispatcher field_technician technician viewer" },
  // Menu do núcleo sem ação; a rota exige sessions:read.
  "tenant.userSessions": { 110: "legacy_management_consultation", "010": "field_dispatcher field_technician manager technician viewer" },
  // Entrada só de rota sem módulo para derivar gate individual; rota exige legacy_archive:read_media.
  "tenant.legacyArchiveMedia": { "0-1": "manager" },
  // A página de Estoque em custódia não tem PermissionGuard inline; o menu aplica módulo e gates financeiros.
  "reports.stock": { "001": "field_dispatcher field_technician legacy_management_consultation technician viewer" },
  // Faturamento não tem guarda inline; o menu aplica gates financeiros e recorte de papéis.
  "reports.billing": { "001": "field_dispatcher field_technician legacy_management_consultation technician viewer" },
  // Edital não tem guarda inline; o menu verifica Pátios, impound:notice_edict e gate da tela.
  "reports.noticeEdict": { "001": "field_dispatcher field_technician legacy_management_consultation technician viewer" },
  // Menu por módulo de Estoque; a rota exige inventory_items:read.
  "inventory.items": { 110: "field_dispatcher field_technician legacy_management_consultation technician" },
  // Menu pelo Financeiro; a rota exige commissions:read ou commissions:read_own.
  "finance.commissions": { 110: "field_dispatcher legacy_management_consultation viewer" },
  // Menu pelo módulo Auditoria; a rota exige ação de leitura de auditoria.
  "tenant.auditWeb": { 110: "field_dispatcher field_technician legacy_management_consultation technician viewer" },
  // Menu pelo módulo Aprovações; a rota exige work_orders:read.
  "operations.approvals": { 110: "legacy_management_consultation" },
  // Menu pelo módulo Clientes; a rota exige customers:read.
  "registry.customers": { 110: "legacy_management_consultation" },
  // Menu pelo módulo Cadastros; a rota exige tags:read.
  "registry.tags": { 110: "legacy_management_consultation" },
  // Menu pelo módulo Cadastros; a rota exige vehicle_types:read.
  "registry.vehicleTypes": { 110: "legacy_management_consultation" },
  // Menu pelo módulo Cadastros; a rota exige geographic:read.
  "registry.cities": { 110: "legacy_management_consultation" },
  // Menu pelo módulo Cadastros; a rota exige pois:read.
  "registry.pois": { 110: "legacy_management_consultation" },
};

test("G3 · diagnóstico e menu nas telas da organização, com a porta web de Serviços", async (t) => {
  const tenantId = "org";
  const userId = "user";
  const screens = SCREEN_ACCESS_CATALOG.filter(({ id }) => !id.startsWith("platform."));
  const app = await readFile(new URL("../frontend/src/App.tsx", import.meta.url), "utf8");
  const tariffsGuard = await readFile(new URL("../frontend/src/guards/TariffsRouteGuard.tsx", import.meta.url), "utf8");
  const governedPath = (source: string) => source.match(/<GovernedMenuRouteGuard\s+path="([^"]+)"/)?.[1];
  const routes = new Map(
    app.split(/<Route\b/).flatMap((declaration) => {
      const path = declaration.match(/^\s+path="([^"]+)"/)?.[1];
      if (!path) return [];
      const guards = [...declaration.matchAll(/<PermissionGuard\s+permissions\s*=\s*\{\s*\[([^\]]*)\]\s*\}\s*>/g)]
        .map(([, values]) => [...values!.matchAll(/"([^"]+)"/g)].map(([, key]) => key!));
      const menuPath = governedPath(declaration)
        ?? (/<TariffsRouteGuard\b/.test(declaration) ? governedPath(tariffsGuard) : undefined);
      const custom = [...declaration.matchAll(/<([A-Z]\w*(?:Guard|Gate))\b/g)]
        .map(([, name]) => name)
        .filter((name) => name !== "PermissionGuard");
      const redirect = declaration.match(/<Navigate\s+to="([^"]+)"/)?.[1];
      return [[path, { guards, menuPath, custom, redirect }] as const];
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

  const inlineDifferences = new Map<string, Map<string, string[]>>();
  // Abas, redirecionamentos e guardas próprias têm cálculo fora dos PermissionGuard inline de App.tsx.
  const structuralCases = new Map<string, string>();
  for (const { id, path } of screens) {
    const [routePath, query] = path.split("?");
    const route = routes.get(routePath!);
    if (!route) continue;
    if (query) structuralCases.set(id, path);
    else if (route.redirect) structuralCases.set(id, "redireciona para " + route.redirect);
    else if (!route.menuPath && route.custom.length) structuralCases.set(id, route.custom.join(", "));
  }
  assert.deepEqual(Object.fromEntries(structuralCases), {
    "tenant.legacyArchive": "LegacyArchiveRouteGuard",
    "finance.charges": "redireciona para /finance?aba=rec",
    "finance.invoices": "redireciona para /finance/documentos-fiscais",
    "finance.payments": "redireciona para /finance?aba=pag",
    "patios.otherDestinations": "ExitQueueRouteGuard",
    "patios.judicialRemovals": "ExitQueueRouteGuard",
    "patios.auctions": "LeiloesRouteGuard",
    "finance.receivables": "/finance?aba=rec",
    "finance.payables": "/finance?aba=pag",
  }, "classificação das telas cuja entrada não é um PermissionGuard inline");
  const governedPaths = getGovernedNavigationPaths();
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
      const flatten = (items: readonly NavigationItem[]): NavigationItem[] =>
        items.flatMap((item) => [item, ...flatten(item.children ?? [])]);
      const flattenedMenu = flatten(menu);
      const menuIds = new Set(flattenedMenu.map(({ id }) => id));
      const canAccessGovernedPath = (path: string) => canAccessGovernedMenuPath({ items: flattenedMenu, governedPaths }, path);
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

        const route = routes.get(screen.path);
        const inlineOpen = route?.guards.every((alternatives) => alternatives.some((key) => access.has(key)));
        if (route?.menuPath) {
          assert.equal(route.menuPath, screen.path, context);
          const webOpen = inlineOpen && canAccessGovernedPath(route.menuPath);
          assert.equal(webOpen, visible, context);
          assert.equal(webOpen, row.result === "open", context);
        } else if (route && !structuralCases.has(screen.id) && modules.length) {
          const webOpen = inlineOpen;
          const diagnosed = row.result === "open";
          if (webOpen !== diagnosed || (listed && webOpen !== visible)) {
            const state = [diagnosed, listed ? visible : null, webOpen]
              .map((open) => open === null ? "-" : open ? "1" : "0").join("");
            const states = inlineDifferences.get(screen.id) ?? new Map<string, string[]>();
            const affectedRoles = states.get(state) ?? [];
            affectedRoles.push(role);
            states.set(state, affectedRoles);
            inlineDifferences.set(screen.id, states);
          }
        }

        if (screen.id === services.id) {
          const expected = modules.includes("master_data") && individual
            && access.has("service_catalog:read") && access.has("screen:billing_catalog");
          assert.equal(visible, expected, context);
          assert.equal(row.result, expected ? "open" : "closed", context);
          assert.equal(row.blockedByAction, individual && !expected, context);
          const shortcut = buildDashboardKpiDetail(
            { id: "services", label: "Serviços", value: "0", delta: "", tone: "default" },
            "api", emptyTimeseries("api"), (permission) => access.has(permission), canAccessGovernedPath,
          ).cta?.to;
          assert.equal(shortcut, expected ? screen.path : undefined, context + " / atalho do Dashboard");
        }
      }
    }
  }
  t.diagnostic(screens.length + " telas × " + roles.length + " papéis × 2 configurações de módulos");
  const actualInlineDifferences = Object.fromEntries(
    [...inlineDifferences].map(([id, states]) => [
      id, Object.fromEntries([...states].map(([state, affectedRoles]) => [state, affectedRoles.sort().join(" ")])),
    ]),
  );
  for (const id of new Set([...Object.keys(knownInlineDifferences), ...Object.keys(actualInlineDifferences)])) {
    assert.deepEqual(
      actualInlineDifferences[id],
      knownInlineDifferences[id],
      "mudou a paridade diagnóstico × menu × rota inline: " + id,
    );
  }
  t.diagnostic(Object.keys(knownInlineDifferences).length + " diferenças inline herdadas, com estados e papéis fixados");

});
