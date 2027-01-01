import assert from "node:assert/strict";
import test from "node:test";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { applyFleetProfileDefaults, restrictFleetToReach } from "../src/modules/core-saas/permissions/fleet-profile-policy.js";
for (const role of ["tenant_admin", "manager", "finance"] as const) {
 test(`CERT-1 ${role}: alcance de pátio preserva as áreas do veículo`, () => {
  const keys = restrictFleetToReach(ROLE_PERMISSIONS[role], false);
  for (const area of ["fuel_logs", "maintenance_orders", ...(role === "manager" ? ["damages"] : ["insurance_policies", "fines"])]) {
   assert.ok(keys.includes(`${area}:read`), `${role} ${area}:read`);
   assert.ok(keys.includes(`${area}:create`), `${role} ${area}:create`);
  }
 });
}
test("CERT-2 compras e fornecedores sobrevivem à política da Frota", () => {
 for (const role of ["manager", "operator", "finance", "inventory"] as const) {
  const existing = ["purchase_orders:read", "purchase_orders:create", "purchase_quotes:read", "suppliers:workshop", "screen:fleet.purchase-orders", "screen:fleet.purchase-quotes"];
  const after = applyFleetProfileDefaults(existing, [role]);
  for (const key of existing) assert.ok(after.includes(key), `${role} ${key}`);
 }
 for (const role of ["manager", "inventory"] as const) {
  assert.ok(ROLE_PERMISSIONS[role].includes("purchase_quotes:create"));
  assert.ok(ROLE_PERMISSIONS[role].includes("screen:fleet.purchase-quotes"));
 }
 assert.ok(!ROLE_PERMISSIONS.finance.includes("purchase_quotes:approve"));
});
test("CERT-3 Auditor consulta sem escrita e app mantém ações com alcance desconhecido", () => {
 const audit = applyFleetProfileDefaults(["purchase_quotes:create", "suppliers:update", "fuel_logs:create"], ["auditor"]);
 for (const key of audit.filter(key => /^(purchase_|suppliers:|fuel_logs:)/.test(key))) assert.ok(key.endsWith(":read"), key);
 for (const role of ["field_technician", "technician"]) {
  const actions = ["fuel_logs:create", "damages:create", "maintenance_orders:create"];
  assert.deepEqual(restrictFleetToReach(applyFleetProfileDefaults(actions, [role]), false), actions);
 }
});

test("CERT-4 seguros: lista, total, detalhe e edição usam base do veículo, incluindo sem base", async () => {
 const { PrismaInsurancePolicyRepository } = await import("../src/modules/insurance-policies/insurance-policy-prisma.repository.js");
 const { randomUUID } = await import("node:crypto");
 const tenantId = randomUUID(), userId = randomUUID(), yardId = randomUUID();
 const wheres: any[] = [];
 const record = (result: unknown) => async ({ where }: any) => { wheres.push(where); return result; };
 const repository = new PrismaInsurancePolicyRepository({
  insurancePolicy: { findMany: record([]), count: record(0), findFirst: record(null), updateManyAndReturn: record([]) },
  userAccessScope: { findMany: async () => [{ id: randomUUID(), scope_type: "YARD", yard_id: yardId }] },
  user: { findFirst: async () => null }, userRoleAssignment: { count: async () => 0 },
 } as never);
 await repository.list({ tenantId, visibleTo: userId, search: "apólice", limit: 10, offset: 0 } as never);
 await (repository.findById as Function)(tenantId, randomUUID(), userId);
 await repository.update({ tenantId, visibleTo: userId, insurancePolicyId: randomUUID(), seguradora: "Seguradora" } as never);
 assert.equal(wheres.length, 4);
 for (const where of wheres) {
  assert.equal(where.AND?.[0].tenant_id, tenantId);
  assert.deepEqual(where.AND?.[1], { vehicle: { is: { tenant_id: tenantId, OR: [{ base_yard_id: null }, { base_yard_id: { in: [yardId] } }] } } });
 }
});

test("CERT-5 seguros: portão de pátio encaminha cadastro e dinheiro ao recorte do veículo", async () => {
 const { classifyYardArea } = await import("../src/modules/navigation/yard-areas.js");
 for (const [method, path] of [
  ["GET", "/insurance-policies"], ["GET", "/insurance-policies/item"], ["PATCH", "/insurance-policies/item"],
  ["GET", "/insurance-policies/payable-review"], ["GET", "/insurance-policies/item/payable"],
  ["POST", "/insurance-policies/item/payable"], ["DELETE", "/insurance-policies/item/payable"],
  ["GET", "/insurance-policies/item/payable/installments"], ["GET", "/insurance-policies/item/payable/installments/preview"],
  ["POST", "/insurance-policies/item/payable/installments"],
 ]) assert.equal(classifyYardArea(method!, path!).class, "SEPARA", `${method} ${path}`);
});

test("CERT-6 tabela: dez perfis, cada célula de ver e operar", () => {
 const columns = [
  ["screen:registry.vehicles", "vehicles"], ["screen:registry.providerVehicles", "provider_vehicles"],
  ["screen:registry.guincheiros", "tow_drivers"], ["screen:fleet.fuel", "fuel_logs"],
  ["screen:fleet.maintenance", "maintenance_orders"], ["screen:fleet.purchase-orders", "purchase_orders"],
  ["screen:fleet.purchase-quotes", "purchase_quotes"], ["screen:fleet.fines", "fines"],
  ["screen:fleet.insurance", "insurance_policies"], ["screen:fleet.damages", "damages"],
  ["screen:fleet.statement", "professional_statements"], ["screen:telemetry.quilometragem", "telemetry"],
  ["screen:telemetry.rastreamento", "telemetry"],
 ] as const;
 // 0 ausente; 1 consulta; 2 opera. Compras vem da decisão específica do caixa.
 const matrix = [
  ["grupo", "tenant_admin", true, [2,2,2,2,2,2,2,2,2,2,2,1,1]],
  ["administrador do pátio", "tenant_admin", false, [2,2,2,2,2,2,2,2,2,2,0,0,0]],
  ["gestor", "manager", true, [2,2,2,2,2,2,2,0,0,2,0,1,1]],
  ["escritório", "operator", true, [1,1,1,0,0,2,0,0,0,0,0,0,1]],
  ["campo", "field_dispatcher", true, [1,0,1,0,0,0,0,0,0,0,0,0,1]],
  ["financeiro", "finance", true, [0,0,0,2,2,2,1,2,2,0,2,0,0]],
  ["estoque", "inventory", true, [0,0,0,0,2,2,2,0,0,0,0,0,0]],
  ["pátio", "legacy_yard_operator", false, [1,0,0,0,0,0,0,0,0,0,0,0,0]],
  ["auditor", "auditor", true, [1,1,1,1,1,1,1,1,1,1,1,1,1]],
  ["guincheiro", "field_technician", false, [0,0,0,0,0,0,0,0,0,0,0,0,0]],
 ] as const;
 for (const [label, role, wide, cells] of matrix) {
  const keys = restrictFleetToReach(ROLE_PERMISSIONS[role], wide);
  columns.forEach(([screen, domain], index) => {
   const visible = keys.includes(screen) && keys.includes(`${domain}:read`);
   const operates = visible && domain !== "telemetry" && keys.some(key => key.startsWith(domain + ":") && key !== `${domain}:read`);
   assert.equal(visible, cells[index]! > 0, `${label} ${screen}: ver`);
   assert.equal(operates, cells[index] === 2, `${label} ${screen}: operar`);
  });
 }
});

test("CERT-7 leitura financeira por origem usa o recorte do Seguro após conferir a apólice", async () => {
 const { default: express } = await import("express");
 const { createPayableSourceRoutes } = await import("../src/modules/financial-titles/payable-source.routes.js");
 const { closeServer, getBaseUrl } = await import("./helpers/auth-identity-fixture.js");
 const app = express();
 let owned = false, reads = 0;
 app.use((request, _response, next) => {
  request.tenantContext = { explicitPermissions: true, tenantId: "organization-a", userId: "person", roles: ["tenant_admin"], permissions: ["financial_titles:read", "insurance_policies:read", "screen:fleet.insurance"] };
  next();
 });
 app.use("/api/v1/insurance-policies", createPayableSourceRoutes({
  sourceType: "insurance_policy", resolveOwnership: async () => { owned = true; },
  resolveService: async () => ({ findVisibleBySource: async () => undefined }) as never,
  readPayable: async () => { assert.equal(owned, true); reads++; return undefined; },
 } as never));
 const server = app.listen(0, "127.0.0.1");
 try {
  const response = await fetch(`${await getBaseUrl(server)}/api/v1/insurance-policies/policy/payable`);
  assert.equal(response.status, 200);
  assert.equal(reads, 1);
 } finally { await closeServer(server); }
});

test("CERT-8 resolvedor sem leitor de alcance preserva áreas recortadas e fecha só as desconhecidas", async () => {
 const { PersistentAuthorizationService } = await import("../src/modules/core-saas/services/persistent-authorization.service.js");
 const auth = new PersistentAuthorizationService(
  { listByUserForTenant: async () => [{ role: { id: "role", key: "tenant_admin" } }] },
  { listPermissionsByRoleId: async () => ROLE_PERMISSIONS.tenant_admin.map(key => ({ permission: { key } })) },
  { findStatusForTenant: async () => ({ status: "active" }) },
  { listByUserForTenant: async () => [] },
 );
 const result = await auth.resolveForActor({ tenantId: "organization-a", userId: "person" });
 for (const key of ["screen:fleet.fuel", "screen:fleet.maintenance", "screen:fleet.insurance", "screen:fleet.fines", "screen:fleet.damages", "purchase_quotes:create"])
  assert.ok(result.permissions.includes(key as never), key);
 for (const key of ["screen:fleet.statement", "screen:telemetry.quilometragem", "screen:telemetry.rastreamento"])
  assert.ok(!result.permissions.includes(key as never), key);
});
