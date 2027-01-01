import assert from "node:assert/strict";
import test from "node:test";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { buildCommandDestinations } from "../frontend/src/components/command-palette/logic.js";
import { getMenuForCurrentUser, getGovernedNavigationPaths } from "../src/modules/navigation/navigation.service.js";
import { composeEffectiveScreenPermissions, SCREEN_ACCESS_CATALOG } from "../src/modules/navigation/screen-access.registry.js";
import { resolvePermissionsForRoles, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import { CANONICAL_MODULE_KEYS } from "../src/modules/platform/platform-modules.service.js";

const now = new Date("2027-01-01T08:00:00Z");
const policy = { mode: "view", allow: ["inventory_items:read"], deny: ["inventory_items:create"] };
async function resolve(overrides: Record<string, unknown> = {}, base = ["inventory_items:create"]) {
  const grant = { effect: "allow", starts_at: new Date("2026-12-31"), expires_at: null, revoked_at: null,
    permission: { key: "screen:inventory.items" }, access_policy: policy, ...overrides };
  const service = new PersistentAuthorizationService(
    { async listByUserForTenant() { return [{ role: { id: "r", key: "inventory" } }]; } },
    { async listPermissionsByRoleId() { return base.map((key) => ({ permission: { key } })); } },
    { async findStatusForTenant() { return { status: "active" }; } },
    { async listByUserForTenant() { return [grant]; } }, () => now,
  );
  return service.resolveForActor({ tenantId: "tenant", userId: "person" });
}

test("T-01 · Ver concede leitura e impede escrita mesmo se o perfil escreve", async () => {
  const result = await resolve();
  assert.ok(result.permissions.includes("inventory_items:read"));
  assert.ok(!result.permissions.includes("inventory_items:create"));
});
test("T-02 · prazo vencido e revogação retiram também as ações", async () => {
  for (const overrides of [{ expires_at: now }, { revoked_at: now }, { starts_at: new Date("2028-01-01") }]) {
    const result = await resolve(overrides, []);
    assert.ok(!result.permissions.includes("inventory_items:read"));
  }
});
test("T-03 · negação explícita vence a ação concedida", async () => {
  const result = await resolve({ effect: "deny" }, []);
  assert.ok(!result.permissions.includes("inventory_items:read"));
});

function fixture() {
  const service = new CoreSaasRegistry();
  const tenant = service.createTenant({ name: "Organização de teste" });
  const user = service.createUser({ tenantId: tenant.id, name: "Administrador", email: "admin@example.test", roles: ["tenant_admin"] });
  const target = service.createUser({ tenantId: tenant.id, name: "Operador", email: "operator@example.test", roles: ["operator"] });
  const actor: AuthenticatedActor = { tenantId: tenant.id, userId: user.id, roles: ["tenant_admin"], permissions: ["users.manage", "users.read", "inventory_items:read"], explicitPermissions: true };
  return { service, tenant, user, target, actor };
}
test("T-04 · administrador não concede a si mesmo", () => {
  const { service, tenant, user, actor } = fixture();
  assert.throws(() => service.upsertUserPermissionGrant({ tenantId: tenant.id, userId: user.id, permission: "inventory_items:read", effect: "allow", reason: "Teste", expiresAt: new Date("2028-01-01") }, actor), /gestor do grupo/i);
  assert.equal(service.listUserPermissionGrants(user.id, tenant.id).length, 0);
});
test("T-05 · administrador não concede o que não tem", () => {
  const { service, tenant, target, actor } = fixture();
  assert.throws(() => service.upsertUserPermissionGrant({ tenantId: tenant.id, userId: target.id, permission: "cheques:read", effect: "allow", reason: "Teste", expiresAt: new Date("2028-01-01") }, actor), /não possui/i);
});
test("T-06 · acesso sem dinheiro dispensa prazo", () => {
  const { service, tenant, target, actor } = fixture();
  const grant = service.upsertUserPermissionGrant({ tenantId: tenant.id, userId: target.id, permission: "users.read", effect: "allow", reason: "Teste" }, actor);
  assert.equal(grant.expiresAt, null);
});
test("T-07 · dinheiro sem prazo não deixa registro nem histórico de concessão", () => {
  const { service, tenant, target, actor } = fixture();
  const before = service.getAuditEventsForTenant(tenant.id).length;
  assert.throws(() => service.upsertUserPermissionGrant({ tenantId: tenant.id, userId: target.id, permission: "cheques:read", effect: "allow", reason: "Teste" }, { ...actor, permissions: ["users.manage", "cheques:read"] }), /prazo|expiration/i);
  assert.equal(service.listUserPermissionGrants(target.id, tenant.id).length, 0);
  assert.equal(service.getAuditEventsForTenant(tenant.id).length, before);
});
test("T-08 · pessoa de outra organização não recebe liberação", () => {
  const { service, tenant, actor } = fixture();
  const other = service.createTenant({ name: "Outra organização" });
  const target = service.createUser({ tenantId: other.id, name: "Outra pessoa", email: "other@example.test", roles: ["operator"] });
  assert.throws(() => service.upsertUserPermissionGrant({ tenantId: tenant.id, userId: target.id, permission: "inventory_items:read", effect: "allow", reason: "Teste", expiresAt: new Date("2028-01-01") }, actor), { statusCode: 404 });
  assert.equal(service.listUserPermissionGrants(target.id, other.id).length, 0);
});
test("T-09 · ter a chave não transforma operador em administrador de acessos", () => {
  const { service, tenant, target, actor } = fixture();
  assert.throws(() => service.upsertUserPermissionGrant({ tenantId: tenant.id, userId: target.id, permission: "inventory_items:read", effect: "allow", reason: "Teste", expiresAt: new Date("2028-01-01") }, { ...actor, roles: ["operator"] }), /administrador|gestor/i);
});
test("T-10 · validade invertida é recusada", () => {
  const { service, tenant, target, actor } = fixture();
  assert.throws(() => service.upsertUserPermissionGrant({ tenantId: tenant.id, userId: target.id, permission: "inventory_items:read", effect: "allow", reason: "Teste", startsAt: new Date("2021-01-01"), expiresAt: new Date("2020-01-01") }, actor), /validade|validity/i);
});
test("T-11 · tela Ver captura leitura e bloqueio de escrita no registro individual", () => {
  const { service, tenant, target, actor } = fixture();
  const grant = service.upsertUserPermissionGrant({ tenantId: tenant.id, userId: target.id,
    permission: "screen:inventory.items", effect: "allow", accessMode: "view", reason: "Consulta", expiresAt: new Date("2028-01-01") },
    { ...actor, permissions: resolvePermissionsForRoles(["tenant_admin"]) });
  assert.equal(grant.accessPolicy?.mode, "view");
  assert.ok(grant.accessPolicy?.allow.includes("inventory_items:read"));
  assert.ok(grant.accessPolicy?.deny.includes("inventory_items:create"));
  assert.ok(!grant.accessPolicy?.allow.includes("inventory_items:create"));
});
test("T-12 · Usar captura somente ações que o autor possui", () => {
  const { service, tenant, target, actor } = fixture();
  const grant = service.upsertUserPermissionGrant({ tenantId: tenant.id, userId: target.id,
    permission: "screen:inventory.items", effect: "allow", accessMode: "use", reason: "Operação", expiresAt: new Date("2028-01-01") },
    { ...actor, permissions: ["users.manage", "screen:inventory.items", "screen:inventory.itemDetail", "inventory_items:read", "inventory_items:create"] });
  assert.equal(grant.accessPolicy?.mode, "use");
  assert.ok(grant.accessPolicy?.allow.includes("inventory_items:create"));
  assert.ok(!grant.accessPolicy?.allow.includes("inventory_items:update"));
  assert.deepEqual(service.getUserForTenant(target.id, tenant.id).roles, ["operator"]);
});

for (const permission of ["inventory_items:read", "service_quotes:read"] as const) {
  test(`T-13 · valores de ${permission} também exigem prazo`, () => {
    const { service, tenant, target, actor } = fixture();
    assert.throws(() => service.upsertUserPermissionGrant({ tenantId: tenant.id, userId: target.id,
      permission, effect: "allow", reason: "Acesso a valores" }, { ...actor, permissions: ["users.manage", permission] }),
    { reason: "allow_expiration_required" });
    assert.equal(service.listUserPermissionGrants(target.id, tenant.id).length, 0);
  });
}

test("T-14 · gestor de unidade concede o acesso que possui sem mudar o perfil", () => {
  const { service, tenant, target, actor } = fixture();
  const grant = service.upsertUserPermissionGrant({ tenantId: tenant.id, userId: target.id,
    permission: "users.read", effect: "allow", reason: "Consulta de equipe" }, { ...actor, roles: ["legacy_unit_manager"] });
  assert.equal(grant.permission, "users.read");
  assert.equal(grant.expiresAt, null);
  assert.deepEqual(service.getUserForTenant(target.id, tenant.id).roles, ["operator"]);
});

test("T-15 · Ver recebe 403 ao gravar na rota real; Usar grava a mesma entrada", async () => {
  const [{ default: express }, { createInventoryItemRouter }, { InventoryService }, { InMemoryInventoryRepository },
    { MemoryCoreSaasAdapter }, { getBaseUrl, closeServer }] = await Promise.all([
    import("express"), import("../src/modules/inventory/inventory.routes.js"),
    import("../src/modules/inventory/inventory.service.js"), import("../src/modules/inventory/inventory.repository.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"), import("./helpers/auth-identity-fixture.js"),
  ]);
  const { service, tenant, target } = fixture();
  const inventory = new InventoryService(new InMemoryInventoryRepository());
  const app = express();
  app.use(express.json(), createInventoryItemRouter(new MemoryCoreSaasAdapter(service), async () => inventory));
  const server = app.listen(0, "127.0.0.1");
  const base = await getBaseUrl(server);
  const view = await resolve();
  // No arnês de memória, o cabeçalho carrega o snapshot do resolvedor acima.
  // JWT e persistência reais são medidos separadamente na janela -db.
  const post = (authorization: typeof view) => fetch(`${base}/inventory-items`, {
    method: "POST", headers: { "content-type": "application/json", "x-tenant-id": tenant.id,
      "x-user-id": target.id, "x-role": authorization.roles.join(","), "x-permissions": authorization.permissions.join(",") },
    body: JSON.stringify({ sku: "D01-CONSULTA", name: "Item de teste", unit: "un" }),
  });
  const list = () => inventory.listItems({ tenantId: tenant.id, userId: target.id, roles: view.roles, permissions: view.permissions }, {});
  try {
    const refused = await post(view);
    assert.equal(refused.status, 403, await refused.text());
    assert.equal((await list()).items.length, 0, "403 não cria item");
    const use = await resolve({ access_policy: { mode: "use", allow: ["inventory_items:read", "inventory_items:create"], deny: [] } });
    const created = await post(use);
    assert.equal(created.status, 201, await created.text());
    assert.equal((await list()).items.length, 1, "controle: entrada válida chega ao serviço em Usar");
  } finally {
    await closeServer(server);
  }
});

test("T-16 · bloquear tela retira também leitura e escrita no servidor", async () => {
  const { service, tenant, target, actor } = fixture();
  const grant = service.upsertUserPermissionGrant({ tenantId: tenant.id, userId: target.id,
    permission: "screen:inventory.items", effect: "deny", reason: "Retirar acesso" }, actor);
  const result = await resolve({ effect: "deny", access_policy: grant.accessPolicy }, ["inventory_items:read", "inventory_items:create"]);
  assert.deepEqual(result.permissions.filter((key) => key === "inventory_items:read" || key === "inventory_items:create"), [], "bloqueio retira leitura e escrita da API");
});

for (const source of ["perfil", "outro ajuste"] as const) {
  test(`${source === "perfil" ? "T-17" : "T-18"} · restaurar Ver não reabre escrita que o autor não possui (${source})`, () => {
    const { service, tenant, actor } = fixture();
    const target = service.createUser({ tenantId: tenant.id, name: "Pessoa", email: "restore@example.test", roles: [source === "perfil" ? "inventory" : "viewer"] });
    if (source === "outro ajuste") service.upsertUserPermissionGrant({ tenantId: tenant.id, userId: target.id,
      permission: "inventory_items:create", effect: "allow", reason: "Operação anterior", expiresAt: new Date("2028-01-01") },
      { ...actor, permissions: ["users.manage", "inventory_items:create"] });
    const reader = { ...actor, permissions: [...actor.permissions, "screen:inventory.items" as const] };
    const grant = service.upsertUserPermissionGrant({ tenantId: tenant.id, userId: target.id,
      permission: "screen:inventory.items", effect: "allow", accessMode: "view", reason: "Só consulta", expiresAt: new Date("2028-01-01") }, reader);
    const audits = service.getAuditEventsForTenant(tenant.id).length;
    assert.throws(() => service.revokeUserPermissionGrant(grant.id, tenant.id, reader, target.id, "Restaurar"), { reason: "individual_grant_permission_missing" });
    assert.equal(service.listUserPermissionGrants(target.id, tenant.id).find((item) => item.id === grant.id)?.revokedAt, null);
    assert.equal(service.getAuditEventsForTenant(tenant.id).length, audits);
  });
}

test("T-19 · retirar Ver é permitido quando não restaura nenhuma escrita", () => {
  const { service, tenant, actor } = fixture();
  const target = service.createUser({ tenantId: tenant.id, name: "Consulta", email: "read-only@example.test", roles: ["viewer"] });
  const reader = { ...actor, permissions: [...actor.permissions, "screen:inventory.items" as const] };
  const grant = service.upsertUserPermissionGrant({ tenantId: tenant.id, userId: target.id,
    permission: "screen:inventory.items", effect: "allow", accessMode: "view", reason: "Consulta", expiresAt: new Date("2028-01-01") }, reader);
  service.revokeUserPermissionGrant(grant.id, tenant.id, reader, target.id, "Retirar consulta");
  assert.ok(service.listUserPermissionGrants(target.id, tenant.id)[0]?.revokedAt);
});

for (const transition of ["encurtar prazo", "adiar início", "mudar para Usar"] as const) {
  test(`T-20 · editar restrição não reabre escrita alheia: ${transition}`, () => {
    const { service, tenant, actor } = fixture();
    const target = service.createUser({ tenantId: tenant.id, name: "Estoque", email: "update-access@example.test", roles: ["inventory"] });
    const input = { tenantId: tenant.id, userId: target.id, permission: "screen:inventory.items", effect: "allow" as const,
      accessMode: "view" as const, reason: "Consulta definida", expiresAt: new Date("2090-01-01") };
    const before = service.upsertUserPermissionGrant(input, { ...actor, permissions: resolvePermissionsForRoles(["tenant_admin"]) });
    const reader = { ...actor, permissions: [...actor.permissions, "screen:inventory.items" as const,
      ...(transition === "mudar para Usar" ? ["inventory_items:create" as const] : [])] };
    const update = transition === "encurtar prazo" ? { expiresAt: new Date("2030-01-01") }
      : transition === "adiar início" ? { startsAt: new Date("2080-01-01") } : { accessMode: "use" as const };
    const audits = service.getAuditEventsForTenant(tenant.id).length;
    assert.throws(() => service.upsertUserPermissionGrant({ ...input, ...update }, reader), { reason: "individual_grant_permission_missing" });
    assert.deepEqual(service.listUserPermissionGrants(target.id, tenant.id), [before]);
    assert.equal(service.getAuditEventsForTenant(tenant.id).length, audits);
  });
}

test("T-21 · estender Ver sem reabrir escrita continua permitido", () => {
  const { service, tenant, actor } = fixture();
  const target = service.createUser({ tenantId: tenant.id, name: "Estoque", email: "extend-access@example.test", roles: ["inventory"] });
  const input = { tenantId: tenant.id, userId: target.id, permission: "screen:inventory.items", effect: "allow" as const,
    accessMode: "view" as const, reason: "Consulta", expiresAt: new Date("2030-01-01") };
  const before = service.upsertUserPermissionGrant(input, { ...actor, permissions: resolvePermissionsForRoles(["tenant_admin"]) });
  const after = service.upsertUserPermissionGrant({ ...input, expiresAt: new Date("2090-01-01") },
    { ...actor, permissions: [...actor.permissions, "screen:inventory.items"] });
  assert.equal(after.id, before.id);
  assert.equal(after.expiresAt?.toISOString(), "2090-01-01T00:00:00.000Z");
  assert.ok(after.accessPolicy?.deny.includes("inventory_items:update"));
});

const simulations: readonly [string, Role, string, string, string][] = [
  ["operador de pátio + financeiro", "legacy_yard_operator", "Gestor Operacional", "financial_entries:read", "/finance"],
  ["operador de pátio + cheques", "legacy_yard_operator", "Gestor Operacional", "cheques:read", "/finance/cheques"],
  ["operador de escritório + financeiro", "operator", "Operador", "financial_entries:read", "/finance"],
  ["campo + usuários", "field_dispatcher", "Operação de Campo", "users.read", "/users"],
  ["financeiro + pátios", "finance", "Financeiro", "yard:read", "/patios/patios"],
  ["estoque + OS", "inventory", "Estoque", "work_orders:read", "/work-orders"],
  ["administrador + cotação", "tenant_admin", "Administrador", "service_quotes:read", "/operations/quotes"],
];
for (const [label, role, uiRole, action, path] of simulations) {
  test(`T-MENU · ${label}: menu e busca respeitam a liberação`, () => {
    const permissions = composeEffectiveScreenPermissions([...resolvePermissionsForRoles([role]), action], CANONICAL_MODULE_KEYS);
    const menu = getMenuForCurrentUser({ userId: "person", tenantId: "tenant", roles: [role], permissions, enabledModules: CANONICAL_MODULE_KEYS, organizationWide: true });
    const session = { backendRoles: [role], permissions, menu: { items: menu, governedPaths: getGovernedNavigationPaths(), enabledModules: CANONICAL_MODULE_KEYS, allowedScreenIds: SCREEN_ACCESS_CATALOG.map(({ id }) => id), hasMetadata: true } };
    const destinations = buildCommandDestinations([uiRole], (key) => permissions.includes(key), session);
    assert.ok(destinations.some((item) => item.path === path), `${label}: ${path}`);
  });
}

// O mesmo comando vermelho mede o provedor real da web; sem navegador ou banco.
await import("../frontend/tests/d01-pessoa-permissions.test.js");
