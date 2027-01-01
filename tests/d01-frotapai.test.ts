import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { register } from "node:module";
import test from "node:test";
import { ROLE_PERMISSIONS, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";

// Expectativa independente: remover uma chave do padrão deve quebrar esta prova.
const screens = {
  vehicles: "screen:registry.vehicles", trailers: "screen:registry.providerVehicles", drivers: "screen:registry.guincheiros",
  fuel: "screen:fleet.fuel", maintenance: "screen:fleet.maintenance", orders: "screen:fleet.purchase-orders", quotes: "screen:fleet.purchase-quotes",
  fines: "screen:fleet.fines", insurance: "screen:fleet.insurance", damages: "screen:fleet.damages",
  statement: "screen:fleet.statement", detail: "screen:fleet.statementDetail",
  mileage: "screen:telemetry.quilometragem", tracking: "screen:telemetry.rastreamento",
};
const all = Object.values(screens);
// O job do servidor não instala os pacotes da web. Os ícones não entram na prova: só eles viram funções vazias.
async function stubSidebarIcons(): Promise<void> {
  const source = await readFile(new URL("../frontend/src/layouts/appSidebarNav.ts", import.meta.url), "utf8");
  const names = /import \{([^}]*)\} from "lucide-react"/.exec(source)![1]!.split(",")
    .map((name) => name.trim()).filter((name) => name && !name.startsWith("type ")).map((name) => name.split(" as ")[0]!);
  const icons = `data:text/javascript,${encodeURIComponent(names.map((name) => `export const ${name} = () => null;`).join(""))}`;
  register(`data:text/javascript,${encodeURIComponent(`export const resolve = (specifier, context, next) => specifier === "lucide-react"
    ? { url: ${JSON.stringify(icons)}, format: "module", shortCircuit: true } : next(specifier, context);`)}`);
}
async function resolve(role: Role, organizationWide = true, deny?: string, tenantId = "organization-a", allow?: string, stored?: readonly string[]) {
  return new PersistentAuthorizationService(
    { listByUserForTenant: async () => [{ role: { id: "role", key: role } }] },
    { listPermissionsByRoleId: async () => (stored ?? ROLE_PERMISSIONS[role]).map(key => ({ permission: { key } })) },
    { findStatusForTenant: async (_user, tenant) => tenant === "organization-a" ? { status: "active" } : null },
    { listByUserForTenant: async () => [...(deny ? [{ effect: "deny", starts_at: new Date(0), expires_at: null, revoked_at: null, permission: { key: deny } }] : []), ...(allow ? [{ effect: "allow", starts_at: new Date(0), expires_at: null, revoked_at: null, permission: { key: allow } }] : [])] },
    () => new Date(),
    () => ["vehicles", "telemetry", "patios"],
    async () => ({ organizationWide }),
  ).resolveForActor({ tenantId, userId: "person" });
}
for (const role of ["tenant_admin"] as const) {
  test(`T-01 ${role}: toda Frota e operações sem liberação nominal`, async () => {
    const result = await resolve(role);
    for (const key of [...all, "purchase_quotes:read", "purchase_quotes:create", "purchase_quotes:approve", "purchase_quotes:share", "purchase_orders:receive", "vehicles:update"])
      assert.ok(result.permissions.includes(key as never), key);
  });
}
test("T-02 gestor de outra organização não herda a Frota", async () => {
  assert.deepEqual((await resolve("tenant_admin", true, undefined, "organization-b")).permissions, []);
});
test("T-03 negação individual continua vencendo padrão", async () => {
  assert.ok(!(await resolve("tenant_admin", true, screens.fuel)).permissions.includes(screens.fuel as never));
});
const expected: Array<[Role, string[]]> = [
  ["manager", [screens.orders, screens.quotes, screens.vehicles, screens.trailers, screens.drivers, screens.fuel, screens.maintenance, screens.damages, screens.mileage, screens.tracking]],
  ["operator", [screens.vehicles, screens.trailers, screens.drivers, screens.tracking]],
  ["field_dispatcher", [screens.vehicles, screens.drivers, screens.tracking]],
  ["finance", [screens.orders, screens.quotes, screens.fuel, screens.maintenance, screens.fines, screens.insurance, screens.statement, screens.detail]],
  ["inventory", [screens.maintenance, screens.orders, screens.quotes]],
  ["auditor", all],
  ["legacy_yard_operator", [screens.vehicles]],
  ["field_technician", []], ["technician", []],
];
for (const [role, expectedScreens] of expected) {
  test(`T-04 ${role}: padrão aprovado exato`, async () => {
    const result = await resolve(role);
    assert.deepEqual(all.filter(key => result.permissions.includes(key as never)).sort(), [...expectedScreens].sort());
    if (["operator", "field_dispatcher", "auditor", "legacy_yard_operator"].includes(role)) {
      for (const key of result.permissions.filter(key => /^(vehicles|provider_vehicles|tow_drivers|fuel_logs|maintenance_orders|fines|insurance_policies|damages|professional_statements):/.test(key)))
        assert.ok(key.endsWith(":read"), `${role}: ${key}`);
    }
  });
}
test("T-05 pátio: veículos disponíveis, telas sem recorte fechadas mesmo para administrador", async () => {
  for (const role of ["tenant_admin", "legacy_yard_operator"] as const) {
    const result = await resolve(role, false);
    assert.ok(result.permissions.includes(screens.vehicles as never));
    for (const key of [screens.statement])
      assert.ok(!result.permissions.includes(key as never), `${role}: ${key}`);
    assert.equal(result.permissions.includes(screens.tracking as never), role === "tenant_admin");
    assert.equal(result.permissions.includes(screens.mileage as never), role === "tenant_admin");
  }
});

test("T-06 veículos: lista e detalhe do pátio incluem veículos sem base", async () => {
  const { randomUUID } = await import("node:crypto");
  const { PrismaVehicleRepository } = await import("../src/modules/vehicles/vehicle-prisma.repository.js");
  const tenantId = randomUUID(), userId = randomUUID(), yardId = randomUUID();
  const wheres: unknown[] = [];
  const record = (result: unknown) => async ({ where }: { where: unknown }) => { wheres.push(where); return result; };
  const repository = new PrismaVehicleRepository({
    vehicle: { findMany: record([]), count: record(0), findFirst: record(null) },
    userAccessScope: { findMany: async () => [{ id: randomUUID(), scope_type: "YARD", yard_id: yardId }] },
    user: { findFirst: async () => null }, userRoleAssignment: { count: async () => 0 },
  } as never);
  const actor = { tenantId, userId };
  await repository.listVisible(actor, { tenantId, limit: 10, offset: 0 });
  await repository.findVisibleById(actor, randomUUID());
  for (const where of wheres) assert.deepEqual((where as { AND: unknown[] }).AND[1], { OR: [{ base_yard_id: null }, { base_yard_id: { in: [yardId] } }] });
});

test("T-07 menu do servidor oferece as treze telas ao administrador sem concessão nominal", async () => {
  const { getMenuForCurrentUser } = await import("../src/modules/navigation/navigation.service.js");
  const auth = await resolve("tenant_admin");
  const menu = getMenuForCurrentUser({ tenantId: "organization-a", userId: "person", roles: auth.roles, permissions: auth.permissions, enabledModules: ["vehicles", "telemetry", "patios", "finance"] });
  const ids = new Set(menu.map(item => item.id));
  for (const key of all.filter(key => key !== screens.detail)) assert.ok(ids.has(key.slice(7)), key);
});
test("T-08 sidebar de produção: Frota aberta após Visão geral, Veículos e localização juntos", async () => {
  await stubSidebarIcons();
  const { buildSidebarNav } = await import("../frontend/src/layouts/appSidebarNav.js");
  const { getMenuForCurrentUser } = await import("../src/modules/navigation/navigation.service.js");
  const auth = await resolve("tenant_admin");
  const menu = getMenuForCurrentUser({ tenantId: "organization-a", roles: auth.roles, permissions: auth.permissions, enabledModules: ["vehicles", "telemetry", "patios", "finance"] });
  const groups = buildSidebarNav(["Administrador"], new Set(), 2, [], { permissions: auth.permissions, backendRoles: auth.roles, menu: { items: menu, governedPaths: menu.map(item => item.path), enabledModules: ["vehicles", "telemetry", "patios", "finance"] } });
  assert.equal(groups[1]?.label, "FROTA");
  assert.equal(groups[1]?.items.find(item => item.path === "/cadastros/viaturas")?.label, "Veículos");
  for (const path of ["/telemetria/quilometragem", "/telemetria/rastreamento", "/fleet/purchase-orders"])
    assert.ok(groups[1]?.items.some(item => item.path === path), path);
  const closed = buildSidebarNav(["Administrador"], new Set(), 2, [], { permissions: [], backendRoles: ["tenant_admin"], menu: { items: [], governedPaths: [], enabledModules: [] } });
  assert.ok(!closed.some(group => group.label === "FROTA"));
});

test("T-09 pátio: áreas do veículo abertas; projeções sem recorte continuam fechadas", async () => {
  const result = await resolve("tenant_admin", false);
  for (const key of [screens.statement, screens.detail, "professional_statements:read"])
    assert.ok(!result.permissions.includes(key as never), key);
  for (const key of [screens.fuel, screens.maintenance, screens.fines, screens.insurance, screens.damages, screens.tracking, screens.mileage,
    "fuel_logs:create", "maintenance_orders:create", "fines:create", "insurance_policies:create", "damages:create"])
    assert.ok(result.permissions.includes(key as never), key);
});

test("T-10 liberações nominais existentes continuam válidas; negação e pátio continuam superiores", async () => {
  const nominal = await resolve("manager", true, undefined, "organization-a", screens.fines, [...ROLE_PERMISSIONS.manager, "fines:read", "fines:create", "fines:update"]);
  assert.ok(nominal.permissions.includes(screens.fines as never));
  assert.ok(nominal.permissions.includes("fines:read"));
  const denied = await resolve("manager", true, screens.fines, "organization-a", screens.fines);
  assert.ok(!denied.permissions.includes(screens.fines as never));
  const restricted = await resolve("tenant_admin", false, undefined, "organization-a", screens.statement);
  assert.ok(!restricted.permissions.includes(screens.statement as never));
});

test("T-11 JWT nas rotas reais: administrador chega às treze telas; consulta não chega à escrita", async () => {
  const { default: express } = await import("express");
  const { attachAuthenticatedActor } = await import("../src/modules/auth/middleware/authenticated-actor.middleware.js");
  const { signAccessToken } = await import("../src/modules/auth/services/jwt.service.js");
  const { closeServer, getBaseUrl, jwtFixtureActor } = await import("./helpers/auth-identity-fixture.js");
  const { createVehicleRouter } = await import("../src/modules/vehicles/vehicle.routes.js");
  const { createProviderVehicleRouter } = await import("../src/modules/provider-vehicles/provider-vehicle.routes.js");
  const { createTowDriverRouter } = await import("../src/modules/tow-drivers/tow-driver.routes.js");
  const { createFuelLogRouter } = await import("../src/modules/fuel-logs/fuel-log.routes.js");
  const { createMaintenanceOrderRouter } = await import("../src/modules/maintenance-orders/maintenance-order.routes.js");
  const { createPurchaseOrderRouter } = await import("../src/modules/purchase-orders/purchase-order.routes.js");
  const { createPurchaseQuoteRouter } = await import("../src/modules/purchase-quotes/purchase-quote.routes.js");
  const { createFineRouter } = await import("../src/modules/fines/fine.routes.js");
  const { createInsurancePolicyRouter } = await import("../src/modules/insurance-policies/insurance-policy.routes.js");
  const { createDamageRouter } = await import("../src/modules/damages/damage.routes.js");
  const { createProfessionalStatementRouter } = await import("../src/modules/professional-statements/professional-statement.routes.js");
  const { createTelemetryRouter } = await import("../src/modules/telemetry/telemetry.routes.js");
  let serviceCalls = 0;
  const service = async () => {
    serviceCalls++;
    return {
      currentTime: () => new Date("2027-01-01T00:00:00Z"),
      list: async () => ({ items: [], total: 0, limit: 20, offset: 0 }),
      totalsForOrders: async () => new Map(),
      getKm: async () => [], getTrack: async () => [],
      getStatement: async () => ({ operatorProfileId: "professional", professionalName: "Profissional", manageable: true,
        summary: { currentBalance: 0, totalDebits: 0, totalCredits: 0, count: 0 }, items: [], total: 0, limit: 20, offset: 0 }),
    } as never;
  };
  const app = express();
  app.use(express.json());
  app.use("/api/v1", attachAuthenticatedActor(),
    createVehicleRouter(service), createProviderVehicleRouter(service), createTowDriverRouter(service),
    createFuelLogRouter(service), createMaintenanceOrderRouter(service), createPurchaseOrderRouter({ resolveService: service }),
    createPurchaseQuoteRouter({ resolveService: service }), createFineRouter(undefined as never, service),
    createInsurancePolicyRouter(undefined as never, service), createDamageRouter(undefined as never, service),
    createProfessionalStatementRouter(service), createTelemetryRouter(service, async () => true));
  const server = app.listen(0, "127.0.0.1");
  const headers = async (role: Role) => ({ authorization: `Bearer ${await signAccessToken({ user_id: "person", tenant_id: "organization-a", roles: [role], email: jwtFixtureActor("organization-a", "person", [role]).email })}` });
  try {
    const base = await getBaseUrl(server);
    const admin = await headers("tenant_admin");
    for (const path of ["vehicles", "provider-vehicles", "tow-drivers", "fuel-logs", "maintenance-orders", "purchase-orders", "purchase-quotes", "fines", "insurance-policies", "damages", "professional-statements", "telemetry/km", "telemetry/track"]) {
      const response = await fetch(`${base}/api/v1/${path}`, { headers: admin });
      assert.equal(response.status, 200, `${path}: ${await response.text()}`);
    }
    assert.equal(serviceCalls, 13, "as treze rotas reais chegaram ao serviço");
    for (const role of ["operator", "field_dispatcher", "auditor", "legacy_yard_operator"] as const) {
      const response = await fetch(`${base}/api/v1/vehicles`, { method: "POST", headers: await headers(role) });
      assert.equal(response.status, 403, `${role}: ${await response.text()}`);
    }
    assert.equal(serviceCalls, 13, "consulta não chegou ao serviço de escrita");
  } finally { await closeServer(server); }
});

test("T-12 reboques: lista preserva sem base e o vínculo de motorista da regra anterior", async () => {
  const { randomUUID } = await import("node:crypto");
  const { PrismaProviderVehicleRepository } = await import("../src/modules/provider-vehicles/provider-vehicle-prisma.repository.js");
  for (const linked of [false, true]) {
    const tenantId = randomUUID(), userId = randomUUID(), yardId = randomUUID();
    const wheres: Array<{ AND: Array<Record<string, unknown>> }> = [];
    const record = (result: unknown) => async ({ where }: { where: { AND: Array<Record<string, unknown>> } }) => { wheres.push(where); return result; };
    const reach = { organizationWide: false, yardIds: new Set([yardId]), branchIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() };
    const repository = new PrismaProviderVehicleRepository({
      providerVehicle: { findMany: record([]), count: record(0) },
      towDriver: { findFirst: async () => linked ? { supplier_id: randomUUID() } : null },
      userAccessScope: { findMany: async () => [{ id: randomUUID(), scope_type: "YARD", yard_id: yardId }] },
      user: { findFirst: async () => null },
    } as never);
    await repository.list({ tenantId, actorUserId: userId, actorReach: reach, readable: { organizationWide: false, branchIds: new Set<string>(), includesGlobal: true }, limit: 10, offset: 0 });
    assert.equal(wheres.length, 2);
    for (const where of wheres) assert.deepEqual(where.AND.filter(clause => Array.isArray(clause.OR) && clause.OR.some(part => Object.hasOwn(part, "yard_id"))), linked ? [] : [{ OR: [{ yard_id: null }, { yard_id: { in: [yardId] } }] }]);
  }
});

test("T-13 organizações existentes recebem o padrão sem novo provisionamento e consulta perde escrita antiga", async () => {
  const admin = await resolve("tenant_admin", true, undefined, "organization-a", undefined, ["dashboard:read"]);
  for (const key of [...all, "purchase_quotes:read", "purchase_orders:receive"])
    assert.ok(admin.permissions.includes(key as never), key);
  const reader = await resolve("operator", true, undefined, "organization-a", undefined,
    ["vehicles:read", "vehicles:create", "vehicles:update", "fuel_logs:read", "fuel_logs:create"]);
  assert.ok(reader.permissions.includes("vehicles:read"));
  for (const key of ["vehicles:create", "vehicles:update", "fuel_logs:read", "fuel_logs:create"])
    assert.ok(!reader.permissions.includes(key as never), key);
});

test("T-14 compras usam o alcance efetivo: administrador antigo sem linhas e pátio explícito", async () => {
  const { PurchaseOrderService } = await import("../src/modules/purchase-orders/purchase-order.service.js");
  const { PurchaseQuoteService } = await import("../src/modules/purchase-quotes/purchase-quote.service.js");
  for (const organizationWide of [true, false]) {
    const queries: Array<{ yardIds?: readonly string[] }> = [];
    const reach = { organizationWide, yardIds: new Set(["yard-a"]), branchIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() };
    const repository = { withTenant: async (_tenant: string, work: (store: unknown) => Promise<unknown>) => work({
      list: async (query: { yardIds?: readonly string[] }) => { queries.push(query); return { items: [], total: 0, limit: 25, offset: 0 }; },
    }) };
    const deps = {
      accessScopes: { listByUserForTenant: async () => [], readEffectiveReachForTenant: async () => reach },
      resolveSupplier: async () => null, resolveApprovals: async (): Promise<never> => { throw new Error("aprovação não faz parte da leitura"); },
      resolveCostsVisible: async () => true,
    };
    const actor = { tenantId: "organization-a", userId: "person", roles: ["tenant_admin"] as const, permissions: ["purchase_orders:read", "purchase_quotes:read"] as const };
    await new PurchaseOrderService(repository as never, deps).list(actor, {});
    await new PurchaseQuoteService(repository as never, deps).list(actor, {});
    assert.equal(queries.length, 2);
    for (const query of queries) assert.deepEqual(query.yardIds, organizationWide ? undefined : ["yard-a"]);
  }
});

test("T-15 seletores da Frota não exigem acesso ao cadastro completo de Veículos", async () => {
  const { default: express } = await import("express");
  const { attachAuthenticatedActor } = await import("../src/modules/auth/middleware/authenticated-actor.middleware.js");
  const { signAccessToken } = await import("../src/modules/auth/services/jwt.service.js");
  const { closeServer, getBaseUrl, jwtFixtureActor } = await import("./helpers/auth-identity-fixture.js");
  const { createVehicleRouter } = await import("../src/modules/vehicles/vehicle.routes.js");
  const item = { id: "vehicle-a", tenantId: "organization-a", plate: "FRT1001", model: "Guincho", status: "active", isActive: true, notes: "Observação privada", createdBy: "author", updatedBy: "author", createdAt: new Date(0), updatedAt: new Date(0) };
  const app = express();
  app.use("/api/v1", attachAuthenticatedActor(), createVehicleRouter(async () => ({ list: async () => ({ items: [item], total: 1, limit: 20, offset: 0 }) }) as never));
  const server = app.listen(0, "127.0.0.1");
  try {
    const base = await getBaseUrl(server);
    for (const role of ["finance", "inventory", "field_technician"] as const) {
      const actor = jwtFixtureActor("organization-a", "person", [role]);
      const headers = { authorization: `Bearer ${await signAccessToken({ tenant_id: actor.tenantId, user_id: actor.userId, email: actor.email, roles: [role] })}` };
      const response = await fetch(`${base}/api/v1/vehicles/options`, { headers });
      assert.equal(response.status, role === "field_technician" ? 403 : 200, role);
      if (response.status === 200) {
        const body = await response.json() as { items: Array<Record<string, unknown>> };
        assert.equal(body.items[0]?.id, item.id);
        for (const key of ["notes", "createdBy", "updatedBy"]) assert.ok(!Object.hasOwn(body.items[0]!, key), key);
      }
      assert.equal((await fetch(`${base}/api/v1/vehicles`, { headers })).status, 403, `${role}: cadastro completo`);
    }
  } finally { await closeServer(server); }
});

test("T-16 Cotações respeita a tela existente e separa leitura de escrita no servidor", async () => {
  const { default: express } = await import("express");
  const { attachAuthenticatedActor } = await import("../src/modules/auth/middleware/authenticated-actor.middleware.js");
  const { signAccessToken } = await import("../src/modules/auth/services/jwt.service.js");
  const { closeServer, getBaseUrl, jwtFixtureActor } = await import("./helpers/auth-identity-fixture.js");
  const { createPurchaseQuoteRouter } = await import("../src/modules/purchase-quotes/purchase-quote.routes.js");
  let screenGranted = false;
  let reads = 0;
  const app = express();
  app.use("/api/v1", attachAuthenticatedActor(), createPurchaseQuoteRouter({
    resolveAuthorization: async () => ({ roles: ["tenant_admin"], permissions: ["purchase_quotes:read", ...(screenGranted ? ["screen:fleet.purchase-quotes" as const] : [])], deniedPermissions: screenGranted ? [] : ["screen:fleet.purchase-quotes"], source: "persistent_rbac" }),
    resolveService: async () => ({ list: async () => { reads++; return { items: [], total: 0, limit: 20, offset: 0 }; } }) as never,
  }));
  const server = app.listen(0, "127.0.0.1");
  try {
    const base = await getBaseUrl(server);
    const actor = jwtFixtureActor("organization-a", "person", ["tenant_admin"]);
    const headers = { authorization: `Bearer ${await signAccessToken({ tenant_id: actor.tenantId, user_id: actor.userId, email: actor.email, roles: ["tenant_admin"] })}` };
    assert.equal((await fetch(`${base}/api/v1/purchase-quotes`, { headers })).status, 403);
    screenGranted = true;
    assert.equal((await fetch(`${base}/api/v1/purchase-quotes`, { headers })).status, 200);
    assert.equal((await fetch(`${base}/api/v1/purchase-quotes`, { headers, method: "POST" })).status, 403);
    assert.equal(reads, 1, "só a leitura com tela concedida chegou ao serviço");
  } finally { await closeServer(server); }
});
