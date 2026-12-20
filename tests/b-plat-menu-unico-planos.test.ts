import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

import { getMenuForCurrentUser, NAVIGATION_REGISTRY } from "../src/modules/navigation/index.js";
import { SCREEN_ACCESS_CATALOG } from "../src/modules/navigation/screen-access.registry.js";

const root = resolve(import.meta.dirname, "..");
const mainMerge = execFileSync("git", ["rev-list", "--first-parent", "--merges", "--max-count=1", "HEAD"], {
  cwd: root,
  encoding: "utf8",
}).trim();
assert.notEqual(mainMerge, "", "o ramo precisa incorporar a main por merge");
const incorporatedMain = `${mainMerge}^2`;

function blockFrom(source: string, anchor: string, nextAnchor: RegExp): string {
  const start = source.indexOf(anchor);
  assert.notEqual(start, -1, anchor);
  const tail = source.slice(start);
  const next = nextAnchor.exec(tail.slice(anchor.length));
  return tail.slice(0, next ? anchor.length + next.index : undefined);
}

function mainSource(path: string): string {
  return execFileSync("git", ["show", `${incorporatedMain}:${path}`], { cwd: root, encoding: "utf8" });
}

function evaluateMainModule(source: string, requireModule: (specifier: string) => unknown): Record<string, unknown> {
  const transpiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mainModule = { exports: {} as Record<string, unknown> };
  vm.runInNewContext(transpiled, {
    module: mainModule,
    exports: mainModule.exports,
    require: requireModule,
  });
  return mainModule.exports;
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

test("B-PLAT-MENU-UNICO T-11 o catálogo preserva a main incorporada exceto Planos", () => {
  const mainNavigation = evaluateMainModule(
    mainSource("src/modules/navigation/navigation.registry.ts"),
    () => ({}),
  );
  const mainCatalogModule = evaluateMainModule(
    mainSource("src/modules/navigation/screen-access.registry.ts"),
    (specifier) => {
      if (specifier.endsWith("navigation.registry.js")) return mainNavigation;
      if (specifier.endsWith("platform-modules.service.js")) return { normalizeModuleKeys: (keys: string[]) => keys };
      return {};
    },
  );
  const expected = normalizedCatalog(mainCatalogModule.SCREEN_ACCESS_CATALOG);
  const plans = expected.find((entry) => (entry as { id: string }).id === "platform.plansModules") as {
    actionPermissions: string[];
  };
  plans.actionPermissions = ["platform:billing:read"];

  assert.deepEqual(normalizedCatalog(SCREEN_ACCESS_CATALOG), expected);
});
