import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

import { getMenuForCurrentUser, NAVIGATION_REGISTRY } from "../src/modules/navigation/index.js";
import { YARD_CASH_SHARED_OPERATIONS } from "../src/modules/navigation/navigation.registry.js";
import * as legacyCatalog from "../src/modules/core-saas/permissions/legacy-access.catalog.js";
import { SCREEN_ACCESS_CATALOG } from "../src/modules/navigation/screen-access.registry.js";

const root = resolve(import.meta.dirname, "..");

// Os 4 itens `platformOnly` que este bloco apaga de `navigation.registry.ts`, copiados byte a byte de
// `origin/main@33b92c095` (iguais em `f3527fd4`). Congelados aqui para o T-11 reconstruir o catálogo que a
// main gerava SEM ler o histórico git: o checkout do CI é raso, e comparar com a main viva quebraria este
// teste a cada tela nova de outro PR (emenda em-menu-t11-sem-historico).
const MAIN_PLATFORM_ONLY_ITEMS = [
  {
    id: "platform.dashboard",
    label: "Visão Geral",
    description: "Resumo executivo do Console da Plataforma.",
    path: "/platform/dashboard",
    icon: "LayoutDashboard",
    group: "platform",
    order: 10,
    status: "planned",
    requiredPermissions: ["platform:dashboard:read"],
    platformOnly: true,
  },
  {
    id: "platform.tenants",
    label: "Tenants",
    description: "Gestao global de tenants, planos e status.",
    path: "/platform/tenants",
    icon: "Building2",
    group: "platform",
    order: 20,
    status: "implemented",
    requiredPermissions: ["platform:tenants:read"],
    platformOnly: true,
    relatedEndpoints: [
      "GET /api/v1/platform/tenants",
      "POST /api/v1/platform/tenants",
      "PATCH /api/v1/platform/tenants/:tenantId/status",
    ],
  },
  {
    id: "platform.cloudBilling",
    label: "Billing Cloud",
    description: "Uso, custo e rateio cloud no boundary Platform.",
    path: "/platform/cloud-billing",
    icon: "Receipt",
    group: "platform",
    order: 30,
    status: "implemented",
    requiredPermissions: ["platform:cloud-cost-allocation:read"],
    platformOnly: true,
    relatedEndpoints: [
      "GET /api/v1/platform/cloud-usage/summary",
      "GET /api/v1/platform/cloud-costs/summary",
      "GET /api/v1/platform/cloud-cost-allocations/summary",
    ],
  },
  {
    id: "platform.audit",
    label: "Auditoria Platform",
    description: "Auditoria global e eventos sensiveis da plataforma.",
    path: "/platform/audit",
    icon: "ShieldCheck",
    group: "platform",
    order: 40,
    status: "planned",
    requiredPermissions: ["platform:audit:read"],
    platformOnly: true,
  },
] as const;
// Planos na main (`origin/main@33b92c095`): `screen("platform.plansModules", ..., ["platform:modules:manage"])`.
const MAIN_PLANS_ACTION_PERMISSIONS = ["platform:modules:manage"];
const PLANS_ACTION_PERMISSIONS = ["platform:billing:read"];

function blockFrom(source: string, anchor: string, nextAnchor: RegExp): string {
  const start = source.indexOf(anchor);
  assert.notEqual(start, -1, anchor);
  const tail = source.slice(start);
  const next = nextAnchor.exec(tail.slice(anchor.length));
  return tail.slice(0, next ? anchor.length + next.index : undefined);
}

function evaluateModule(source: string, requireModule: (specifier: string) => unknown): Record<string, unknown> {
  const transpiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const evaluated = { exports: {} as Record<string, unknown> };
  vm.runInNewContext(transpiled, {
    module: evaluated,
    exports: evaluated.exports,
    require: requireModule,
  });
  return evaluated.exports;
}

function normalizedCatalog(value: unknown): unknown[] {
  return JSON.parse(JSON.stringify(value))
    .sort((left: { id: string }, right: { id: string }) => left.id.localeCompare(right.id));
}

test("B-PLAT-MENU-UNICO T-05 Planos pede platform:billing:read em rota, menu e catálogo", () => {
  const app = readFileSync(resolve(root, "frontend/src/App.tsx"), "utf8");
  const navigation = readFileSync(resolve(root, "frontend/src/navigation/platformNavigation.ts"), "utf8");
  const catalog = readFileSync(resolve(root, "src/modules/navigation/screen-access.registry.ts"), "utf8");
  const plansRoute = blockFrom(app, 'path="/platform/plans-modules"', /<Route/);
  const tenantModulesRoute = blockFrom(app, 'path="/platform/tenants/:tenantId/modules"', /<Route/);
  const plansItem = blockFrom(navigation, 'id: "platform-modules"', /\n\s*\{/);

  assert.match(plansRoute, /permissions=\{\["platform:billing:read"\]\}/);
  assert.match(plansItem, /requiredPermissions: \["platform:billing:read"\]/);
  assert.match(catalog, /screen\("platform\.plansModules", "\/platform\/plans-modules", \["platform:billing:read"\]\)/);
  assert.match(tenantModulesRoute, /permissions=\{\["platform:modules:manage"\]\}/);
});

test("B-PLAT-MENU-UNICO T-10 o registro do servidor não tem item de plataforma", () => {
  assert.equal(NAVIGATION_REGISTRY.filter((item) => item.platformOnly).length, 0);
  const menu = getMenuForCurrentUser({
    userId: "usr-platform",
    roles: ["super_admin"],
    permissions: [
      "platform:dashboard:read",
      "platform:tenants:read",
      "platform:cloud-cost-allocation:read",
      "platform:audit:read",
    ],
  });
  assert.equal(menu.some((item) => item.group === "platform"), false);
});

test("B-PLAT-MENU-UNICO T-11 o catálogo preserva o da main exceto Planos, sem depender do histórico git", () => {
  // Reconstrução da main: o PRÓPRIO screen-access.registry.ts do head, executado com o registro de navegação
  // que a main tinha (os 4 itens congelados + o registro atual). Uma tela nova de outro PR entra dos dois lados.
  const mainRegistry = [...MAIN_PLATFORM_ONLY_ITEMS, ...NAVIGATION_REGISTRY];
  const reconstructed = evaluateModule(
    readFileSync(resolve(root, "src/modules/navigation/screen-access.registry.ts"), "utf8"),
    (specifier) => {
      if (specifier.endsWith("navigation.registry.js")) return { NAVIGATION_REGISTRY: mainRegistry, YARD_CASH_SHARED_OPERATIONS };
      if (specifier.endsWith("platform-modules.service.js")) return { normalizeModuleKeys: (keys: string[]) => keys };
      if (specifier.endsWith("legacy-access.catalog.js")) return legacyCatalog;
      return {};
    },
  ).SCREEN_ACCESS_CATALOG as Array<{ id: string; actionPermissions: string[] }>;

  // Na main só existia a entrada derivada do registro; a explícita deste bloco é a duplicata e sai.
  const seen = new Set<string>();
  const expected = reconstructed.filter((entry) => {
    if (seen.has(entry.id)) return false;
    seen.add(entry.id);
    return true;
  });
  for (const item of MAIN_PLATFORM_ONLY_ITEMS) {
    assert.equal(reconstructed.filter((entry) => entry.id === item.id).length, 2, `${item.id} explícita no head`);
  }
  assert.equal(reconstructed.length, expected.length + MAIN_PLATFORM_ONLY_ITEMS.length);

  // Planos é a única diferença autorizada: modules:manage na main, billing:read no head.
  const plans = expected.find((entry) => entry.id === "platform.plansModules");
  assert.ok(plans, "platform.plansModules no catálogo");
  assert.deepEqual([...plans.actionPermissions], PLANS_ACTION_PERMISSIONS);
  assert.notDeepEqual(MAIN_PLANS_ACTION_PERMISSIONS, PLANS_ACTION_PERMISSIONS);

  assert.deepEqual(normalizedCatalog(SCREEN_ACCESS_CATALOG), normalizedCatalog(expected));
});
