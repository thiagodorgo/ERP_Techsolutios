import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { InMemoryPlatformOrganizationsRepository } from "../src/modules/platform/platform-organizations.repository.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { NAVIGATION_REGISTRY } from "../src/modules/navigation/navigation.registry.js";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";

const TENANT = "11111111-1111-1111-1111-111111111111";
const ALL_MODULES = ["master_data", "vehicles", "finance"];

const FLEET_SCREENS = [
  { id: "registry.vehicles", path: "/cadastros/viaturas", domain: "vehicles:read", screen: "screen:registry.vehicles", route: "src/modules/vehicles/vehicle.routes.ts" },
  { id: "fleet.fuel", path: "/fleet/fuel", domain: "fuel_logs:read", screen: "screen:fleet.fuel", route: "src/modules/fuel-logs/fuel-log.routes.ts" },
  { id: "fleet.maintenance", path: "/fleet/maintenance", domain: "maintenance_orders:read", screen: "screen:fleet.maintenance", route: "src/modules/maintenance-orders/maintenance-order.routes.ts" },
  { id: "fleet.fines", path: "/fleet/fines", domain: "fines:read", screen: "screen:fleet.fines", route: "src/modules/fines/fine.routes.ts" },
  { id: "fleet.insurance", path: "/fleet/insurance", domain: "insurance_policies:read", screen: "screen:fleet.insurance", route: "src/modules/insurance-policies/insurance-policy.routes.ts" },
  { id: "fleet.damages", path: "/fleet/damages", domain: "damages:read", screen: "screen:fleet.damages", route: "src/modules/damages/damage.routes.ts" },
  { id: "fleet.statement", path: "/fleet/statement", domain: "professional_statements:read", screen: "screen:fleet.statement", route: "src/modules/professional-statements/professional-statement.routes.ts" },
] as const;

function flatten(items: readonly (typeof NAVIGATION_REGISTRY)[number][]): (typeof NAVIGATION_REGISTRY)[number][] {
  return items.flatMap((item) => [item, ...flatten(item.children ?? [])]);
}

function visiblePaths(permissions: readonly string[]): string[] {
  return getMenuForCurrentUser({
    userId: "user-a",
    tenantId: TENANT,
    roles: ["tenant_admin"],
    permissions,
    enabledModules: ALL_MODULES,
  }).map((item) => item.path);
}

test("[CA-01] Frota exige módulo, permissão de domínio e chave da tela no menu", () => {
  const registry = flatten(NAVIGATION_REGISTRY);
  for (const expected of FLEET_SCREENS) {
    const item = registry.find((candidate) => candidate.id === expected.id);
    assert.ok(item, `entrada ausente: ${expected.id}`);
    assert.deepEqual(item.requiredPermissions, [expected.domain], `${expected.id}: domínio read exato`);
    assert.deepEqual(item.requiredScreenPermissions, [expected.screen], `${expected.id}: tela exata`);
    assert.equal(visiblePaths([expected.domain]).includes(expected.path), false, `${expected.id}: domínio sem tela esconde`);
    assert.equal(visiblePaths([expected.screen]).includes(expected.path), false, `${expected.id}: tela sem domínio esconde`);
    assert.equal(visiblePaths([expected.domain, expected.screen]).includes(expected.path), true, `${expected.id}: domínio+tela mostra`);
  }
});

test("[CA-01] rotas e guardas React exigem domínio E tela", async () => {
  const app = await readFile(new URL("../frontend/src/App.tsx", import.meta.url), "utf8");
  for (const expected of FLEET_SCREENS) {
    const routeSource = await readFile(new URL(`../${expected.route}`, import.meta.url), "utf8");
    assert.match(routeSource, new RegExp(expected.screen.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), `${expected.route}: screen guard ausente`);
    const routeAt = app.indexOf(`path=\"${expected.path}\"`);
    assert.notEqual(routeAt, -1, `rota React ausente: ${expected.path}`);
    const routeBlock = app.slice(routeAt, routeAt + 650);
    assert.ok(routeBlock.includes(expected.domain), `${expected.path}: domínio ausente no guard React`);
    assert.ok(routeBlock.includes(expected.screen), `${expected.path}: tela ausente no guard React`);
  }
  const statementRoutes = await readFile(new URL("../src/modules/professional-statements/professional-statement.routes.ts", import.meta.url), "utf8");
  assert.ok(statementRoutes.includes("screen:fleet.statementDetail"), "detalhe do extrato exige a chave própria");
});

test("[CA-01] migração é transacional, literal e não revoga chave alheia", async () => {
  const sql = await readFile(
    new URL("../prisma/migrations/20261216160000_fleet_screen_permissions/migration.sql", import.meta.url),
    "utf8",
  );
  assert.match(sql, /^BEGIN;[\s\S]*COMMIT;\s*$/);
  assert.equal((sql.match(/screen:(?:registry\.vehicles|fleet\.(?:fuel|maintenance|fines|insurance|damages|statement|statementDetail))/g) ?? []).length >= 16, true);
  assert.doesNotMatch(sql, /DELETE[\s\S]*LIKE\s+'screen:%'/i);
  assert.doesNotMatch(sql, /screen:tenant\.dashboard/);
  const targetedRoles = [
    "super_admin", "platform_admin", "tenant_admin", "legacy_consultation",
    "legacy_management_consultation", "legacy_yard_operator", "legacy_release_operator",
    "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager", "legacy_finance",
  ] as const;
  for (const role of targetedRoles) {
    for (const expected of FLEET_SCREENS) {
      // D-DONO-0101-FROTA-TABELA-APROVADA supera a revogação histórica para estes perfis.
      const granted = role === "tenant_admin"
        || (role === "legacy_yard_operator" && expected.screen === "screen:registry.vehicles");
      assert.equal(ROLE_PERMISSIONS[role].includes(expected.screen), granted, `${role}: ${expected.screen}`);
    }
  }
});

test("[CA-02] organização criada para receber importação nasce com Frota e Telemetria desligadas", async () => {
  const repository = new InMemoryPlatformOrganizationsRepository();
  const created = await repository.create({ name: "Organização importada", group: { name: "Grupo importado" }, actorUserId: "actor-a" });
  assert.deepEqual(created.organization.modules, []);
  assert.equal(created.organization.modules.includes("vehicles"), false);
  assert.equal(created.organization.modules.includes("telemetry"), false);
});

test("[CA-01][T-01] servidor devolve 403 quando o ator tem domínio mas não a tela", async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] =
    await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Frota sem tela", modules: ["vehicles"] });
  const user = core.createUser({
    tenantId: tenant.id,
    name: "Gestor sem tela",
    email: "frota-sem-tela@example.invalid",
    roles: ["manager"],
  });
  core.upsertUserPermissionGrant({
    tenantId: tenant.id, userId: user.id, permission: "screen:registry.vehicles",
    effect: "deny", reason: "Negação explícita da tela para testar domínio sem tela",
  }, { tenantId: tenant.id, userId: user.id, roles: ["tenant_admin"], permissions: ROLE_PERMISSIONS.tenant_admin });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);

  try {
    const address = await listeningAddress(server);
    const response = await fetch(`${address}/api/v1/vehicles`, {
      headers: {
        "x-tenant-id": tenant.id,
        "x-user-id": user.id,
        "x-role": "manager",
      },
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json() as { error: { reason: string } }).error.reason, "permission_required");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

async function listeningAddress(server: Server): Promise<string> {
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}
