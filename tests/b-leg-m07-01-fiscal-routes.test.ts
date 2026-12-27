import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";

test("B-LEG-M07-01: backend exige permissão de escrita e nunca devolve a credencial", async () => {
  await withApi(async ({ baseUrl, tenant, manager, viewer }) => {
    const denied = await request(baseUrl, "/api/v1/fiscal/issuer-settings", "POST", headers(tenant, viewer, "viewer"), {
      scopeType: "TENANT", issuerDocument: "12345678000190", issuerMunicipalityCode: "3550308", credentialSecretRef: "secret://fiscal/denied", effectiveFrom: "2026-01-01",
    });
    assert.equal(denied.status, 403);

    const created = await request(baseUrl, "/api/v1/fiscal/issuer-settings", "POST", headers(tenant, manager, "manager"), {
      scopeType: "TENANT", issuerDocument: "12345678000190", issuerMunicipalityCode: "3550308", credentialSecretRef: "secret://fiscal/allowed", effectiveFrom: "2026-01-01",
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.status, "DRAFT");
    assert.equal(created.body.data.credentialConfigured, true);
    assert.equal(JSON.stringify(created.body).includes("secret://"), false);
    assert.equal(JSON.stringify(created.body).includes("credentialSecretRef"), false);
  });
});

test("B-LEG-M07-01: tenant do corpo é ignorado e lista permanece isolada", async () => {
  await withApi(async ({ baseUrl, tenant, otherTenant, manager, otherManager }) => {
    const created = await request(baseUrl, "/api/v1/fiscal/service-classifications", "POST", headers(tenant, manager, "manager"), {
      tenant_id: otherTenant.id, serviceCode: "SERV-ISS", description: "Serviço municipal", allBranches: true, effectiveFrom: "2026-01-01",
    });
    assert.equal(created.status, 201);
    const listA = await request(baseUrl, "/api/v1/fiscal/configuration", "GET", headers(tenant, manager, "manager"));
    const listB = await request(baseUrl, "/api/v1/fiscal/configuration", "GET", headers(otherTenant, otherManager, "manager"));
    assert.equal(listA.body.data.serviceClassifications.length, 1);
    assert.equal(listB.body.data.serviceClassifications.length, 0);
    assert.equal(JSON.stringify(listA.body).includes("tenant_id"), false);
  });
});

test("A02: rota rejeita dia inexistente antes de persistir", async () => {
  await withApi(async ({ baseUrl, tenant, manager }) => {
    const created = await request(baseUrl, "/api/v1/fiscal/tax-rules", "POST", headers(tenant, manager, "manager"), {
      scopeType: "YARD",
      yardId: "55555555-5555-4555-8555-555555555555",
      taxLevel: "MUNICIPAL",
      taxCode: "ISS",
      ratePercent: "5",
      regime: "1",
      effectiveFrom: "2026-02-31",
    });
    assert.equal(created.status, 400);
    assert.equal(created.body.error.reason, "date_required");
    const list = await request(baseUrl, "/api/v1/fiscal/configuration", "GET", headers(tenant, manager, "manager"));
    assert.equal(list.body.data.taxRules.length, 0);
  });
});

const validity = "2026-01-01";
const classification = { serviceCode: "SERV-ISS", description: "Serviço municipal", allBranches: true, effectiveFrom: validity };
const rule = {
  scopeType: "YARD", yardId: "55555555-5555-4555-8555-555555555555", taxLevel: "MUNICIPAL",
  taxCode: "ISS", ratePercent: "5", regime: "1", source: "Lei municipal", effectiveFrom: validity,
};
const issuer = {
  scopeType: "TENANT", issuerDocument: "12345678000190", issuerMunicipalityCode: "3550308",
  credentialSecretRef: "secret://fiscal/allowed", effectiveFrom: validity,
};

for (const [path, body, reason] of [
  ["service-classifications", { ...classification, effectiveFrom: undefined }, "fiscal_vigency_required"],
  ["service-classifications", { ...classification, allBranches: undefined }, "fiscal_scope_required"],
  ["tax-rules", { ...rule, effectiveFrom: undefined }, "fiscal_vigency_required"],
  ["tax-rules", { ...rule, source: undefined }, "fiscal_source_required"],
  ["issuer-settings", { ...issuer, effectiveFrom: undefined }, "fiscal_vigency_required"],
] as const) {
  test(`F19 POST ${path} recusa ${reason} sem gravar`, async () => {
    await withApi(async ({ baseUrl, tenant, manager }) => {
      const auth = headers(tenant, manager, "manager");
      const result = await request(baseUrl, `/api/v1/fiscal/${path}`, "POST", auth, body);
      assert.deepEqual([result.status, result.body.error?.reason], [422, reason]);
      const { getMemoryFiscalRepositoryForTests } = await import("../src/modules/fiscal/fiscal.service.js");
      const stored = await getMemoryFiscalRepositoryForTests().list(tenant.id);
      assert.deepEqual(stored, { serviceClassifications: [], taxRules: [], issuerSettings: [] });
    });
  });
}

test("F19 POST classificação DRAFT ocupa o código sem gravar duplicata", async () => {
  await withApi(async ({ baseUrl, tenant, manager }) => {
    const auth = headers(tenant, manager, "manager");
    const path = "/api/v1/fiscal/service-classifications";
    const first = await request(baseUrl, path, "POST", auth, classification);
    assert.deepEqual([first.status, first.body.data?.status], [201, "DRAFT"]);
    const duplicate = await request(baseUrl, path, "POST", auth, classification);
    assert.deepEqual([duplicate.status, duplicate.body.error?.reason], [409, "fiscal_service_code_exists"]);
    const list = await request(baseUrl, "/api/v1/fiscal/configuration", "GET", auth);
    assert.deepEqual(list.body.data.serviceClassifications.map((item: { id: string }) => item.id), [first.body.data.id]);
  });
});

type Context = { baseUrl: string; tenant: Tenant; otherTenant: Tenant; manager: User; otherManager: User; viewer: User };
async function withApi(callback: (context: Context) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [{ createApp }, { resetFiscalRuntimeForTests }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"), import("../src/modules/fiscal/index.js"), import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"), import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  resetFiscalRuntimeForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização Fiscal A", modules: [] });
  const otherTenant = core.createTenant({ name: "Organização Fiscal B", modules: [] });
  const manager = core.createUser({ tenantId: tenant.id, name: "Gestor A", email: "fiscal-a@example.test", roles: ["manager"] });
  const otherManager = core.createUser({ tenantId: otherTenant.id, name: "Gestor B", email: "fiscal-b@example.test", roles: ["manager"] });
  const viewer = core.createUser({ tenantId: tenant.id, name: "Consulta", email: "fiscal-view@example.test", roles: ["viewer"] });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  try { await callback({ baseUrl: `http://127.0.0.1:${address.port}`, tenant, otherTenant, manager, otherManager, viewer }); }
  finally { await close(server); resetFiscalRuntimeForTests(); }
}

function headers(tenant: Tenant, user: User, role: string): Record<string, string> {
  return { "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": role };
}
async function request(baseUrl: string, path: string, method: string, requestHeaders: Record<string, string>, body?: unknown) {
  const response = await fetch(`${baseUrl}${path}`, { method, headers: requestHeaders, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}
