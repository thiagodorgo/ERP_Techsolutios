import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";

test("POST /financial-institutions cria financeira e retorna 201 sem vazar tenant", async () => {
  await withFinancialInstitutionApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/financial-institutions", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Banco Safra", aliases: ["Safra Financeira"] },
    });

    assert.equal(created.status, 201);
    assert.equal(created.body.data.name, "Banco Safra");
    assert.equal(created.body.data.isActive, true);
    assert.deepEqual(created.body.data.aliases, ["Safra Financeira"]);
    assert.equal(created.body.data.isGlobal, false);
    assert.equal(created.body.data.processCount, 0);
    assert.equal(created.body.data.createdByName, null);
    assert.equal(created.body.data.tenant_id, undefined);
    assert.equal(created.body.data.tenantId, undefined);
    assert.ok(created.body.data.id);
  });
});

test("POST /financial-institutions recusa nome vazio", async () => {
  await withFinancialInstitutionApi(async ({ baseUrl, seed }) => {
    const empty = await requestJson(baseUrl, "/api/v1/financial-institutions", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "   " },
    });

    assert.equal(empty.status, 400);
  });
});

test("POST /financial-institutions recusa nome duplicado no mesmo tenant (sem diferenciar caixa)", async () => {
  await withFinancialInstitutionApi(async ({ baseUrl, seed }) => {
    await requestJson(baseUrl, "/api/v1/financial-institutions", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Banco Itaú" },
    });
    const duplicate = await requestJson(baseUrl, "/api/v1/financial-institutions", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "banco itaú" },
    });

    assert.equal(duplicate.status, 409);
  });
});

test("GET /financial-institutions pagina, filtra por nome e isola tenants", async () => {
  await withFinancialInstitutionApi(async ({ baseUrl, seed }) => {
    await requestJson(baseUrl, "/api/v1/financial-institutions", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Banco Safra" },
    });
    await requestJson(baseUrl, "/api/v1/financial-institutions", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Banco Pan" },
    });

    const listA = await requestJson(baseUrl, "/api/v1/financial-institutions?search=Safra", {
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
    });
    const listB = await requestJson(baseUrl, "/api/v1/financial-institutions", {
      headers: authHeaders(seed.tenantB, seed.managerB, "manager"),
    });

    assert.equal(listA.status, 200);
    assert.equal(listA.body.items.length, 1);
    assert.equal(listA.body.items[0].name, "Banco Safra");
    assert.equal(listA.body.items[0].isGlobal, false);
    assert.equal(listA.body.items[0].processCount, 0);
    assert.equal(listB.body.items.length, 0);
  });
});

test("PATCH /financial-institutions/:id inativa e o filtro ?is_active=false reflete", async () => {
  await withFinancialInstitutionApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/financial-institutions", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Banco XP" },
    });
    const deactivated = await requestJson(baseUrl, `/api/v1/financial-institutions/${created.body.data.id}`, {
      method: "PATCH",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { is_active: false },
    });

    assert.equal(deactivated.status, 200);
    assert.equal(deactivated.body.data.isActive, false);

    const inactive = await requestJson(baseUrl, "/api/v1/financial-institutions?is_active=false", {
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
    });
    assert.equal(inactive.body.items.length, 1);
  });
});

test("rotas exigem permissão no servidor: sem manage, POST/PATCH viram 403", async () => {
  await withFinancialInstitutionApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/financial-institutions", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Banco Sem Permissao" },
    });

    const postAsTechnician = await requestJson(baseUrl, "/api/v1/financial-institutions", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.technicianA, "technician"),
      body: { name: "Banco Nao Autorizado" },
    });
    const patchAsTechnician = await requestJson(baseUrl, `/api/v1/financial-institutions/${created.body.data.id}`, {
      method: "PATCH",
      headers: authHeaders(seed.tenantA, seed.technicianA, "technician"),
      body: { is_active: false },
    });

    assert.equal(postAsTechnician.status, 403);
    assert.equal(patchAsTechnician.status, 403);
  });
});

type SeedData = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly managerA: User;
  readonly managerB: User;
  readonly technicianA: User;
};

type FinancialInstitutionApiContext = {
  readonly baseUrl: string;
  readonly seed: SeedData;
};

async function withFinancialInstitutionApi(callback: (context: FinancialInstitutionApiContext) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";

  const [
    { createApp },
    { resetFinancialInstitutionRuntimeForTests },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/financial-institutions/index.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);

  resetFinancialInstitutionRuntimeForTests();

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const seed = seedCoreSaas(core);
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  const baseUrl = await getBaseUrl(server);

  try {
    await callback({ baseUrl, seed });
  } finally {
    await closeServer(server);
    resetFinancialInstitutionRuntimeForTests();
  }
}

function seedCoreSaas(service: {
  createTenant(input: { readonly name: string; readonly modules?: readonly string[] }): Tenant;
  createUser(input: { readonly tenantId: string; readonly name: string; readonly email: string; readonly roles: readonly string[] }): User;
}): SeedData {
  const tenantA = service.createTenant({ name: "Tenant Fin Inst A", modules: ["dashboard", "work_orders"] });
  const tenantB = service.createTenant({ name: "Tenant Fin Inst B", modules: ["dashboard", "work_orders"] });
  const managerA = service.createUser({
    tenantId: tenantA.id,
    name: "Manager A",
    email: "fin-inst-manager-a@example.com",
    roles: ["manager"],
  });
  const managerB = service.createUser({
    tenantId: tenantB.id,
    name: "Manager B",
    email: "fin-inst-manager-b@example.com",
    roles: ["manager"],
  });
  const technicianA = service.createUser({
    tenantId: tenantA.id,
    name: "Technician A",
    email: "fin-inst-technician-a@example.com",
    roles: ["technician"],
  });

  return { tenantA, tenantB, managerA, managerB, technicianA };
}

function authHeaders(tenant: Tenant, user: User, role: string): Record<string, string> {
  return {
    "x-tenant-id": tenant.id,
    "x-user-id": user.id,
    "x-role": role,
  };
}

async function requestJson(
  baseUrl: string,
  path: string,
  options: {
    readonly method?: string;
    readonly headers?: Record<string, string>;
    readonly body?: unknown;
  } = {},
) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: {
      "content-type": "application/json",
      ...options.headers,
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();

  return {
    status: response.status,
    body: text ? JSON.parse(text) : null,
  };
}

async function getBaseUrl(server: Server): Promise<string> {
  await new Promise<void>((resolve) => {
    server.once("listening", resolve);
  });

  const address = server.address();
  assert.notEqual(address, null);
  assert.notEqual(typeof address, "string");

  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}
