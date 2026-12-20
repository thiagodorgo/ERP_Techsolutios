import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import { getMenuForCurrentUser, NAVIGATION_REGISTRY } from "../src/modules/navigation/index.js";

const root = resolve(import.meta.dirname, "..");

function blockFrom(source: string, anchor: string, nextAnchor: RegExp): string {
  const start = source.indexOf(anchor);
  assert.notEqual(start, -1, anchor);
  const tail = source.slice(start);
  const next = nextAnchor.exec(tail.slice(anchor.length));
  return tail.slice(0, next ? anchor.length + next.index : undefined);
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
