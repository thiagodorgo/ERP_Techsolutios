import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";
import ts from "typescript";

import { createUsersRouter } from "../src/modules/core-saas/routes/users.routes.js";
import type { ICoreSaasService } from "../src/modules/core-saas/services/core-saas-service.interface.js";
import { CoreSaasError, type AuthenticatedActor, type User, type UserPermissionGrant } from "../src/modules/core-saas/types/core-saas.types.js";
import { getGovernedNavigationPaths, getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";
import { composeEffectiveScreenPermissions, getAllowedScreenIds, getUserScreenPresentation, SCREEN_ACCESS_CATALOG } from "../src/modules/navigation/screen-access.registry.js";
import { readUserScreenAccess } from "../src/modules/core-saas/routes/users-screen-access.js";
import { NAVIGATION_REGISTRY } from "../src/modules/navigation/navigation.registry.js";
import type { NavigationItem } from "../src/modules/navigation/navigation.types.js";
import { CANONICAL_MODULE_KEYS } from "../src/modules/platform/platform-modules.service.js";
import { isValidPermission, STANDARD_ROLES, resolvePermissionsForRoles } from "../src/modules/core-saas/permissions/catalog.js";
import { canOpenFinanceSubscreen, FINANCE_SUBSCREENS } from "../frontend/src/modules/finance/screen-access.js";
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

test("T-G0-cat: credenciais, unidades e reboques têm concessões independentes", () => {
  const screens = ["registry.authorityCredentials", "registry.authorityUnits", "registry.providerVehicles"] as const;
  for (const id of screens) {
    const key = `screen:${id}` as const;
    assert.ok(isValidPermission(key), key);
    assert.deepEqual(SCREEN_ACCESS_CATALOG.find((entry) => entry.id === id)?.gatePermissions, [key]);
    assert.deepEqual(getAllowedScreenIds([key]), [id]);
  }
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
    assert.deepEqual(Object.keys(payload.data).sort(), ["catalogVersion", "modules", "screens", "target"]);
    assert.deepEqual(payload.data.target, { state: "active" });
    const item = payload.data.screens.find(({ screenId }: { screenId: string }) => screenId === "registry.tariffs");
    assert.deepEqual(Object.keys(item).sort(), [
      "adjustable", "adjustment", "adjustmentExpiresAt", "adjustmentId", "adjustmentMode", "adjustmentModuleKey", "blockedByAction", "canBlock", "canGrantUse", "canGrantView", "canRestore", "default", "label", "moduleKeys", "moduleLabel", "requiresExpiration", "result", "screenId",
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
  // Margem de veículos é do núcleo: abre no menu e na rota; a chave só nega.
  "reports.vehicleMargin": { "011": "field_dispatcher field_technician legacy_management_consultation manager technician tenant_admin viewer" },
  // A rota aceita também tenant.manage ou tenant:manage e dispensa gate individual.
  "tenant.settings": { "011": "manager" },
  // billing:read abre menu e rota; o catálogo sem módulo não deriva o gate individual.
  "tenant.billing": { "011": "manager" },
  // Menu do núcleo sem ação; a rota exige users.read ou users:read.
  "tenant.usersWeb": { "011": "manager viewer", "010": "field_dispatcher field_technician technician" },
  // Menu e rota exigem audit.read. A entrada é do núcleo e o diagnóstico do gestor não deriva chave de tela.
  "tenant.userAccess": { "011": "manager" },
  // Entrada só de rota sem módulo para derivar gate individual; rota exige legacy_archive:read_media.
  "tenant.legacyArchiveMedia": { "0-1": "manager" },
  // A página de Estoque em custódia não tem PermissionGuard inline; o menu aplica módulo e gates financeiros.
  "reports.stock": { "001": "field_dispatcher field_technician legacy_management_consultation technician viewer" },
  // Faturamento não tem guarda inline; o menu aplica gates financeiros e recorte de papéis.
  "reports.billing": { "001": "field_dispatcher field_technician legacy_management_consultation technician viewer" },
  // Edital não tem guarda inline; o menu verifica Pátios, impound:notice_edict e gate da tela.
  "reports.noticeEdict": { "001": "field_dispatcher field_technician legacy_management_consultation technician viewer" },
  // Menu por módulo de Estoque; a rota exige inventory_items:read.
  // Menu pelo Financeiro; a rota exige commissions:read ou commissions:read_own.
  "finance.commissions": { 110: "field_dispatcher legacy_management_consultation viewer" },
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

// Mesmo código de produção de 8d17f6912. Cada chave informa a configuração de módulos e o trio
// diagnóstico/menu/rota. Os caminhos com query e os aliases medem a autorização de entrar na página.
const knownAdditionalDifferences: typeof knownInlineDifferences = {
  // D-DONO-0101-FROTA-TABELA-APROVADA: cada perfil nasce com as telas da Frota dele; sem o módulo, o menu e a tela somem e só a guarda da rota as conhece.
  "telemetry.quilometragem": { "sem:001": "manager tenant_admin" },
  "telemetry.rastreamento": { "sem:001": "field_dispatcher manager tenant_admin" },
  "registry.vehicles": { "sem:001": "field_dispatcher manager tenant_admin" },
  "fleet.fuel": { "sem:001": "manager tenant_admin" },
  "fleet.maintenance": { "sem:001": "manager tenant_admin" },
  "fleet.purchase-orders": { "sem:001": "manager tenant_admin" },
  "fleet.purchase-quotes": { "sem:001": "manager tenant_admin" },
  "fleet.fines": { "sem:001": "tenant_admin" },
  "fleet.insurance": { "sem:001": "tenant_admin" },
  "fleet.damages": { "sem:001": "manager tenant_admin" },
  "fleet.statement": { "sem:001": "tenant_admin" },
  "fleet.statementDetail": { "sem:0-1": "tenant_admin" },
  "tenant.checklists": { "sem:001": "field_technician manager tenant_admin viewer" },
  "tenant.legacyArchive": { "sem:001": "manager tenant_admin" },
  "tenant.legacyHolds": { "sem:001": "tenant_admin" },
  "tenant.notifications": { "sem:001": "field_dispatcher field_technician legacy_management_consultation manager technician tenant_admin viewer" },
  "tenant.notificationsCentral": { "sem:001": "field_dispatcher manager tenant_admin" },
  "operations.checklists": { "sem:001": "field_technician manager technician tenant_admin viewer" },
  "operations.workOrders": { "sem:001": "field_dispatcher field_technician manager technician tenant_admin viewer" },
  "operations.map": { "sem:001": "field_dispatcher manager tenant_admin viewer" },
  "operations.quotes": { "sem:001": "field_dispatcher field_technician manager technician tenant_admin viewer" },
  "operations.dispatches": { "sem:001": "field_dispatcher field_technician manager tenant_admin viewer" },
  "finance.dashboard": { "sem:001": "manager tenant_admin viewer" },
  "finance.charges": { "sem:001": "manager tenant_admin viewer" },
  "finance.invoices": { "sem:001": "tenant_admin", "todos:110": "viewer" },
  "finance.fiscalDocuments": { "sem:001": "tenant_admin" },
  "tenant.fiscalConfiguration": { "sem:001": "manager tenant_admin" },
  "tenant.integrations": { "sem:001": "tenant_admin" },
  "finance.payments": { "sem:001": "manager tenant_admin viewer" },
  "finance.cheques": { "sem:001": "manager tenant_admin viewer" },
  "finance.period_closes": { "sem:001": "manager tenant_admin viewer" },
  "finance.payouts": { "sem:001": "manager tenant_admin" },
  "group.panel": { "sem:001": "manager tenant_admin viewer" },
  "telemetry.acessos": { "sem:001": "field_dispatcher manager tenant_admin" },
  "telemetry.recusas": { "sem:001": "field_dispatcher manager tenant_admin" },
  "telemetry.dispositivos": { "sem:001": "field_dispatcher manager tenant_admin" },
  "patios.yards": { "sem:001": "field_dispatcher field_technician legacy_management_consultation manager technician tenant_admin viewer" },
  "patios.processes": { "sem:001": "field_dispatcher field_technician legacy_management_consultation manager technician tenant_admin viewer" },
  "patios.authorityRemovals": { "sem:001": "legacy_management_consultation tenant_admin" },
  "patios.releases": { "sem:001": "field_dispatcher field_technician legacy_management_consultation manager technician tenant_admin viewer" },
  "patios.cash": { "sem:001": "manager tenant_admin" },
  "patios.otherDestinations": { "sem:001": "manager tenant_admin", "todos:110": "field_dispatcher field_technician legacy_management_consultation technician viewer" },
  "patios.judicialRemovals": { "sem:001": "manager tenant_admin", "todos:110": "field_dispatcher field_technician legacy_management_consultation technician viewer" },
  "reports.processMovements": { "sem:001": "legacy_management_consultation manager tenant_admin" },
  "reports.stock": { "sem:001": "field_dispatcher field_technician legacy_management_consultation manager technician tenant_admin viewer" },
  "reports.billing": { "sem:001": "field_dispatcher field_technician legacy_management_consultation manager technician tenant_admin viewer" },
  "reports.noticeEdict": { "sem:001": "field_dispatcher field_technician legacy_management_consultation manager technician tenant_admin viewer" },
  // Margem de veículos é do núcleo: a rota recorta por pátio e oculta os valores sem reports:money:read.
  "reports.vehicleMargin": { "sem:011": "field_dispatcher field_technician legacy_management_consultation manager technician tenant_admin viewer" },
  "patios.profiles": { "sem:001": "field_dispatcher field_technician manager technician tenant_admin viewer" },
  "patios.tariffs": { "sem:001": "field_dispatcher field_technician legacy_management_consultation manager technician tenant_admin viewer" },
  "patios.presentations": { "sem:001": "legacy_management_consultation manager tenant_admin" },
  "operations.approvals": { "sem:001": "field_dispatcher field_technician manager technician tenant_admin viewer" },
  "registry.parties": { "sem:001": "legacy_management_consultation manager tenant_admin" },
  "registry.customers": { "sem:001": "field_dispatcher field_technician manager technician tenant_admin viewer" },
  "registry.branches": { "sem:001": "field_dispatcher field_technician legacy_management_consultation manager technician tenant_admin viewer" },
  "registry.suppliers": { "sem:001": "field_dispatcher field_technician legacy_management_consultation manager technician tenant_admin viewer" },
  "registry.financialInstitutions": { "sem:001": "tenant_admin" },
  "registry.authorityCredentials": { "sem:001": "tenant_admin" },
  "registry.authorityUnits": { "sem:001": "field_dispatcher field_technician legacy_management_consultation manager technician tenant_admin viewer" },
  "registry.providerVehicles": { "sem:001": "legacy_management_consultation manager tenant_admin" },
  "registry.guincheiros": { "sem:001": "field_dispatcher legacy_management_consultation manager tenant_admin" },
  "registry.teams": { "sem:001": "field_dispatcher field_technician legacy_management_consultation manager technician tenant_admin viewer" },
  "registry.operatorProfiles": { "sem:001": "field_dispatcher field_technician legacy_management_consultation manager technician tenant_admin viewer" },
  "registry.priceTables": { "sem:001": "field_dispatcher field_technician legacy_management_consultation manager technician tenant_admin viewer" },
  "registry.tags": { "sem:001": "field_dispatcher field_technician manager technician tenant_admin viewer" },
  "registry.financialClassifications": { "sem:001": "tenant_admin" },
  "registry.vehicleTypes": { "sem:001": "field_dispatcher field_technician manager technician tenant_admin viewer" },
  "registry.cities": { "sem:001": "field_dispatcher field_technician manager technician tenant_admin viewer" },
  "registry.pois": { "sem:001": "field_dispatcher field_technician manager technician tenant_admin viewer" },
  "inventory.items": { "sem:001": "manager tenant_admin viewer" },
  "finance.commissions": { "sem:001": "field_technician manager technician tenant_admin" },
  "finance.receivables": { "sem:001": "manager tenant_admin viewer" },
  "finance.payables": { "sem:001": "manager tenant_admin viewer" },
  "tenant.auditWeb": { "sem:001": "manager tenant_admin" },
  "operations.approvalDetail": { "sem:0-1": "field_dispatcher field_technician manager technician tenant_admin viewer" },
  "patios.yardDetail": { "sem:0-1": "field_dispatcher field_technician legacy_management_consultation manager technician tenant_admin viewer" },
  "patios.processDetail": { "sem:0-1": "field_dispatcher field_technician legacy_management_consultation manager technician tenant_admin viewer" },
  "inventory.itemDetail": { "sem:0-1": "manager tenant_admin viewer" },
  "tenant.userLogs": { "sem:0-1": "manager tenant_admin" },
  "operations.fieldOperatorsWeb": { "sem:0-1": "field_dispatcher field_technician manager tenant_admin viewer" },
  "operations.dispatchConsole": { "sem:0-1": "field_dispatcher field_technician manager tenant_admin viewer" },
  "tenant.checklistEditor": { "sem:0-1": "field_technician manager tenant_admin viewer" },
  "operations.workOrderCreate": { "sem:0-1": "field_dispatcher manager tenant_admin" },
  "operations.workOrderDetail": { "sem:0-1": "field_dispatcher field_technician manager technician tenant_admin viewer" },
  "tenant.dashboard": { "sem:011": "field_dispatcher field_technician manager technician viewer" },
  "tenant.settings": { "sem:011": "manager" },
  "tenant.billing": { "sem:011": "manager" },
  "tenant.usersWeb": { "sem:011": "manager viewer", "sem:010": "field_dispatcher field_technician technician" },
  "tenant.userAccess": { "sem:011": "manager" },
  "tenant.legacyArchiveMedia": { "sem:0-1": "manager" },
};

type RouteSession = {
  readonly permissions: readonly string[];
  readonly roles: readonly string[];
};

// Executa os corpos das guardas declaradas pelo App com uma sessão carregada, sem montar as páginas.
// O marcador representa o conteúdo da rota: uma guarda que devolve ErrorState ou Navigate não o entrega.
function compileRouteGuards(app: string, sidebar: string, permissionGuard: string, result: string) {
  const declarations = (source: string, file: string, names: readonly string[]) => {
    const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    return names.map((name) => {
      const declaration = parsed.statements.find((node) =>
        (ts.isFunctionDeclaration(node) && node.name?.text === name) ||
        (ts.isVariableStatement(node) && node.declarationList.declarations.some(
          (entry) => ts.isIdentifier(entry.name) && entry.name.text === name,
        )),
      );
      assert.ok(declaration, `${file}: guarda ou predicado ausente: ${name}`);
      return declaration.getText(parsed).replace(/^export\s+/, "");
    });
  };
  const guardNames = ["LegacyArchiveRouteGuard", "ExitQueueRouteGuard", "LeiloesRouteGuard", "FinancialSharedReadRoute", "FinanceiroRouteGuard"];
  const source = [
    ...declarations(app, "App.tsx", guardNames),
    // O predicado dos relatórios só lê permissões. Os caminhos inicializam a configuração.
    'const ENTRADAS_SAIDAS = { path: "/relatorios/entradas-saidas" };',
    'const REMOCOES_GUARDA = { path: "/relatorios/remocoes" };',
    ...declarations(result, "financial-result.service.ts", ["FINANCIAL_RESULT_PERMISSIONS"]),
    ...declarations(sidebar, "appSidebarNav.ts", [
      "canAccessExitQueue", "canAccessLeiloes", "canAccessFinancialClassifications",
      "PROCESS_REPORT_ACCESS", "canAccessProcessReport",
    ]),
    ...declarations(permissionGuard, "PermissionGuard.tsx", ["PermissionGuard"]),
    `return { PermissionGuard, ${guardNames.join(", ")} };`,
  ].join("\n");
  const { outputText } = ts.transpileModule(`(function () {\n${source}\n})()`, {
    fileName: "route-guards.tsx",
    compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, jsxFactory: "element", jsxFragmentFactory: "Fragment" },
  });
  const content = Symbol("conteúdo da rota");
  const Fragment = (_: unknown, child: unknown) => child;
  const element = (component: (props: object, child?: unknown) => unknown, props: object, child: unknown) =>
    component({ ...props, children: child }, child);
  const instantiate = new Function("element", "Fragment", "useAuth", "usePermissions", "useState", "ErrorState", "Navigate", "useSearchParams",
    `return ${outputText}`,
  ) as (...scope: unknown[]) => Record<string, (props: object) => unknown>;
  return (session: RouteSession) => {
    const can = (permission: string) => session.permissions.includes(permission);
    const guards = instantiate(element, Fragment,
      () => ({ isAuthenticated: true, isLoading: false, session: { user: { backendRoles: session.roles } } }),
      () => ({ permissions: session.permissions, can, hasAny: (permissions: string[]) => permissions.some(can) }),
      (initial: unknown) => [initial, () => {}], () => null, () => null,
      // As telas do catálogo entram sem a aba Resultado: vale o portão comum do Financeiro.
      () => [new URLSearchParams()],
    );
    return (name: string, props: object) => {
      assert.ok(guards[name], `guarda sem execução: ${name}`);
      return guards[name]({ ...props, children: content }) === content;
    };
  };
}

test("T-G3-FIN · chave nominal da subtela só chega à web com o módulo Financeiro", () => {
  for (const [name, screen] of Object.entries(FINANCE_SUBSCREENS)) {
    const key = name as keyof typeof FINANCE_SUBSCREENS;
    const permissions = [screen.permission, ...screen.read];
    for (const enabled of [false, true]) {
      const effective = composeEffectiveScreenPermissions(permissions, enabled ? ["finance"] : [], []);
      assert.equal(canOpenFinanceSubscreen(effective, key), enabled, screen.tab);
    }
  }
});

test("G3 · diagnóstico, menu e autorização da rota web nas telas da organização", async (t) => {
  const tenantId = "org";
  const userId = "user";
  const screens = SCREEN_ACCESS_CATALOG.filter(({ id }) => !id.startsWith("platform."));
  const app = await readFile(new URL("../frontend/src/App.tsx", import.meta.url), "utf8");
  const tariffsGuard = await readFile(new URL("../frontend/src/guards/TariffsRouteGuard.tsx", import.meta.url), "utf8");
  const sidebar = await readFile(new URL("../frontend/src/layouts/appSidebarNav.ts", import.meta.url), "utf8");
  const permissionGuard = await readFile(new URL("../frontend/src/guards/PermissionGuard.tsx", import.meta.url), "utf8");
  const result = await readFile(new URL("../frontend/src/modules/finance/reports/financial-result.service.ts", import.meta.url), "utf8");
  const guardsForSession = compileRouteGuards(app, sidebar, permissionGuard, result);
  const governedPath = (source: string) => source.match(/<GovernedMenuRouteGuard\s+path="([^"]+)"/)?.[1];
  const permissionKeys = (source: string) => [...source.matchAll(/"([^"]+)"/g)].map(([, key]) => key!);
  const routes = new Map(
    app.split(/<Route\b/).flatMap((declaration) => {
      const path = declaration.match(/^\s+path="([^"]+)"/)?.[1];
      if (!path) return [];
      const guards = [...declaration.matchAll(/<PermissionGuard\s+permissions\s*=\s*\{\s*\[([^\]]*)\]\s*\}(?:\s+requireExplicitPermission)?\s*>/g)]
        .map(([, values]) => permissionKeys(values!));
      assert.equal(
        guards.length,
        [...declaration.matchAll(/<PermissionGuard\b/g)].length,
        `${path}: expressão de PermissionGuard não reconhecida pelo G3`,
      );
      const menuPath = governedPath(declaration)
        ?? (/<TariffsRouteGuard\b/.test(declaration) ? governedPath(tariffsGuard) : undefined);
      const custom = [...declaration.matchAll(/<([A-Z]\w*(?:Guard|Gate))\b/g)]
        .map(([, name]) => name)
        .filter((name) => !["PermissionGuard", "GovernedMenuRouteGuard", "TariffsRouteGuard"].includes(name));
      const sharedReadScreen = declaration.match(/<FinancialSharedReadRoute\s+screen="([^"]+)"/)?.[1];
      if (sharedReadScreen) custom.push("FinancialSharedReadRoute");
      const redirect = declaration.match(/<Navigate\s+to="([^"]+)"/)?.[1];
      const exitQueue = declaration.match(/<ExitQueueRouteGuard\s+permissions=\{\[([^\]]*)\]\}\s+screenPermission="([^"]+)"/);
      const customProps = exitQueue ? { permissions: permissionKeys(exitQueue[1]!), screenPermission: exitQueue[2] } : { screen: sharedReadScreen };
      assert.ok(!custom.includes("ExitQueueRouteGuard") || exitQueue, `${path}: propriedades da guarda de fila ausentes`);
      return [[path, { guards, menuPath, custom, customProps, redirect }] as const];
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
  const additionalDifferences = new Map<string, Map<string, string[]>>();
  // As abas usam a entrada da página, os redirecionamentos seguem até o destino e as guardas próprias são executadas.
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
    "tenant.checklists": "redireciona para /operations/checklists?aba=montagem",
    "tenant.legacyArchive": "LegacyArchiveRouteGuard",
    "registry.financialClassifications": "FinancialSharedReadRoute",
    "finance.dashboard": "FinanceiroRouteGuard",
    "finance.charges": "redireciona para /finance?aba=rec",
    "finance.invoices": "redireciona para /finance/documentos-fiscais",
    "finance.payments": "redireciona para /finance?aba=pag",
    "patios.otherDestinations": "ExitQueueRouteGuard",
    "patios.judicialRemovals": "ExitQueueRouteGuard",
    "finance.receivables": "/finance?aba=rec",
    "finance.payables": "/finance?aba=pag",
    "finance.accounts": "/finance?aba=contas",
    "finance.statement": "/finance?aba=extrato",
    "finance.reconciliation": "/finance?aba=conc",
    "finance.archive": "/finance?aba=arquivo",
  }, "classificação das telas cuja entrada não é um PermissionGuard inline");
  const governedPaths = getGovernedNavigationPaths();
  const roles = [...new Set([...STANDARD_ROLES.filter((role) => role !== "super_admin"), "field_technician", "legacy_management_consultation"] as const)];
  const checklistRoles = ["legacy_unit_manager", "legacy_yard_supervisor"] as const;
  for (const modules of [[], CANONICAL_MODULE_KEYS]) {
    const service = {
      async getTenantForActor() { return { modules }; },
      async listUserPermissionGrants() { return []; },
    } as unknown as ICoreSaasService;

    for (const role of [...roles, ...checklistRoles]) {
      const target = { id: userId, tenantId, status: "active", roles: [role] } as User;
      const permissions = composeEffectiveScreenPermissions(resolvePermissionsForRoles(target.roles), modules, []);
      const access = new Set(permissions);
      const organizationWide = permissions.includes("legacy_import:read") || permissions.includes("authority_units:read");
      const menu = getMenuForCurrentUser({ userId, tenantId, roles: target.roles, permissions, enabledModules: modules, organizationWide });
      const flatten = (items: readonly NavigationItem[]): NavigationItem[] =>
        items.flatMap((item) => [item, ...flatten(item.children ?? [])]);
      const flattenedMenu = flatten(menu);
      const menuIds = new Set(flattenedMenu.map(({ id }) => id));
      const canAccessGovernedPath = (path: string) => canAccessGovernedMenuPath({ items: flattenedMenu, governedPaths }, path);
      const guardOpen = guardsForSession({ permissions, roles: target.roles });
      const routeOpen = (path: string, redirects = new Set<string>()): boolean => {
        const [routePath = "", query] = path.split("?");
        if (routePath === "/finance" && query) {
          const tab = new URLSearchParams(query).get("aba");
          const entry = (Object.keys(FINANCE_SUBSCREENS) as (keyof typeof FINANCE_SUBSCREENS)[])
            .find((screen) => FINANCE_SUBSCREENS[screen].tab === tab);
          if (entry && !canOpenFinanceSubscreen(permissions, entry)) return false;
        }
        assert.ok(!redirects.has(routePath), `redirecionamento circular: ${path}`);
        const route = routes.get(routePath);
        assert.ok(route, `destino sem rota: ${path}`);
        if (!route.guards.every((permissions) => guardOpen("PermissionGuard", { permissions }))) return false;
        if (route.menuPath && !canAccessGovernedPath(route.menuPath)) return false;
        if (!route.custom.every((name) => guardOpen(name, route.customProps))) return false;
        return !route.redirect || routeOpen(route.redirect, new Set([...redirects, routePath]));
      };
      const diagnosis = await readUserScreenAccess(service, target);
      assert.deepEqual(diagnosis.screens.map(({ screenId }) => screenId), screens.map(({ id }) => id));

      for (const [index, screen] of screens.entries()) {
        const checklistRole = role === "legacy_unit_manager" || role === "legacy_yard_supervisor";
        if (checklistRole && screen.id !== "operations.checklistRun") continue;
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
        if (route?.menuPath) {
          assert.equal(route.menuPath, screen.path, context);
          const webOpen = routeOpen(screen.path);
          assert.equal(webOpen, visible, context);
          assert.equal(webOpen, row.result === "open", context);
        } else if (routes.has(screen.path.split("?")[0]!)) {
          const webOpen = routeOpen(screen.path);
          const diagnosed = row.result === "open";
          if (webOpen !== diagnosed || (listed && webOpen !== visible)) {
            const state = [diagnosed, listed ? visible : null, webOpen]
              .map((open) => open === null ? "-" : open ? "1" : "0").join("");
            const additional = !modules.length || structuralCases.has(screen.id);
            const differences = additional ? additionalDifferences : inlineDifferences;
            const stateKey = additional ? `${modules.length ? "todos" : "sem"}:${state}` : state;
            const states = differences.get(screen.id) ?? new Map<string, string[]>();
            const affectedRoles = states.get(stateKey) ?? [];
            affectedRoles.push(role);
            states.set(stateKey, affectedRoles);
            differences.set(screen.id, states);
          }
        }

        if (screen.id === "operations.checklistRun" && (role === "manager" || role === "legacy_unit_manager")) {
          assert.equal(routeOpen(screen.path), modules.includes("tenant_checklist"), context + " / entrada do Gestor");
        }

        if (checklistRole) {
          assert.equal(routeOpen("/operations/checklists/vistoria/:runId"), true, context + " / consulta");
          assert.equal(access.has("checklist_runs:execute_collection_exception"),
            role === "legacy_unit_manager", context + " / execução de coleta com justificativa");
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
  const summarizeDifferences = (differences: typeof inlineDifferences) => Object.fromEntries(
    [...differences].map(([id, states]) => [
      id, Object.fromEntries([...states].map(([state, affectedRoles]) => [state, affectedRoles.sort().join(" ")])),
    ]),
  );
  const assertDifferences = (differences: typeof inlineDifferences, expected: typeof knownInlineDifferences, context: string) => {
    assert.deepEqual(summarizeDifferences(differences), expected, "mudou a paridade diagnóstico × menu × rota " + context);
  };
  assertDifferences(additionalDifferences, knownAdditionalDifferences, "com guarda própria, alias, aba ou sem módulos");
  assertDifferences(inlineDifferences, knownInlineDifferences, "inline com todos os módulos");
  for (const [description, expected] of [
    ["inline com todos os módulos", knownInlineDifferences],
    ["com guarda própria, alias, aba ou sem módulos", knownAdditionalDifferences],
  ] as const) {
    t.diagnostic(Object.keys(expected).length + " telas com diferenças herdadas " + description + ", com estados e papéis fixados");
  }

});
