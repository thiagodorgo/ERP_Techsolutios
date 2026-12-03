import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";

// B-LEG-M12-02 — contrato HTTP do cadastro de feriados (/api/v1/holidays). Cobre a permissão
// própria (holidays:read/manage) como AUTORIDADE de backend, o escopo default MUNICIPAL, a recusa
// de NATIONAL pela organização, o 409 de recorrência duplicada e o isolamento por organização.
// Espelha o contrato de vehicle-types (mesma família de Cadastros).

test("POST /api/v1/holidays cria 201 com escopo MUNICIPAL e sem tenant_id no payload", async () => {
  await withHolidaysApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/holidays", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { month: 5, day: 1, name: "Aniversário da cidade" },
    });

    assert.equal(created.status, 201);
    assert.equal(created.body.data.name, "Aniversário da cidade");
    assert.equal(created.body.data.month, 5);
    assert.equal(created.body.data.day, 1);
    assert.equal(created.body.data.scope, "MUNICIPAL");
    assert.equal(created.body.data.scopeLabel, "Municipal");
    assert.equal(created.body.data.isActive, true);
    assert.equal(created.body.data.tenant_id, undefined);
    assert.equal(created.body.data.tenantId, undefined);
    assert.ok(created.body.data.id);
  });
});

test("POST /api/v1/holidays recusa NATIONAL para a organização → 400", async () => {
  await withHolidaysApi(async ({ baseUrl, seed }) => {
    const invalid = await requestJson(baseUrl, "/api/v1/holidays", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { month: 1, day: 1, name: "Confraternização", scope: "NATIONAL" },
    });

    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.reason, "national_not_tenant_managed");
  });
});

test("POST /api/v1/holidays recusa recorrência inválida → 400 invalid_month_day", async () => {
  await withHolidaysApi(async ({ baseUrl, seed }) => {
    const invalid = await requestJson(baseUrl, "/api/v1/holidays", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { month: 2, day: 30, name: "Impossível" },
    });

    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.reason, "invalid_month_day");
  });
});

test("GET /api/v1/holidays pagina e devolve items + pagination", async () => {
  await withHolidaysApi(async ({ baseUrl, seed }) => {
    await requestJson(baseUrl, "/api/v1/holidays", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { month: 1, day: 1, name: "Feriado um" },
    });
    await requestJson(baseUrl, "/api/v1/holidays", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { month: 12, day: 25, name: "Natal" },
    });

    const listed = await requestJson(baseUrl, "/api/v1/holidays?limit=1", {
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
    });

    assert.equal(listed.status, 200);
    assert.equal(listed.body.items.length, 1);
    assert.equal(listed.body.pagination.total, 2);
    assert.equal(listed.body.pagination.limit, 1);
    assert.equal(listed.body.pagination.offset, 0);
  });
});

test("GET /api/v1/holidays/:holidayId devolve o feriado", async () => {
  await withHolidaysApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/holidays", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { month: 11, day: 15, name: "Proclamação da República" },
    });
    const detailed = await requestJson(baseUrl, `/api/v1/holidays/${created.body.data.id}`, {
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
    });

    assert.equal(detailed.status, 200);
    assert.equal(detailed.body.data.id, created.body.data.id);
    assert.equal(detailed.body.data.name, "Proclamação da República");
  });
});

test("PATCH /api/v1/holidays/:holidayId atualiza nome/situação e mantém a recorrência", async () => {
  await withHolidaysApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/holidays", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { month: 9, day: 7, name: "Independência" },
    });
    const patched = await requestJson(baseUrl, `/api/v1/holidays/${created.body.data.id}`, {
      method: "PATCH",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Sete de Setembro", isActive: false },
    });

    assert.equal(patched.status, 200);
    assert.equal(patched.body.data.name, "Sete de Setembro");
    assert.equal(patched.body.data.month, 9);
    assert.equal(patched.body.data.day, 7);
    assert.equal(patched.body.data.isActive, false);
  });
});

test("POST recorrência duplicada na MESMA organização → 409; em OUTRA organização → 201", async () => {
  await withHolidaysApi(async ({ baseUrl, seed }) => {
    const body = { month: 5, day: 1, name: "Aniversário" };
    await requestJson(baseUrl, "/api/v1/holidays", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body,
    });
    const duplicado = await requestJson(baseUrl, "/api/v1/holidays", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body,
    });
    const outraOrganizacao = await requestJson(baseUrl, "/api/v1/holidays", {
      method: "POST",
      headers: authHeaders(seed.tenantB, seed.managerB, "manager"),
      body,
    });

    assert.equal(duplicado.status, 409);
    assert.equal(duplicado.body.error.reason, "duplicate_month_day");
    assert.equal(outraOrganizacao.status, 201);
  });
});

test("isolamento: feriado da organização A não aparece na lista nem no detalhe da B", async () => {
  await withHolidaysApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/holidays", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { month: 6, day: 1, name: "Feriado local A" },
    });

    const listaB = await requestJson(baseUrl, "/api/v1/holidays", {
      headers: authHeaders(seed.tenantB, seed.managerB, "manager"),
    });
    const detalheB = await requestJson(baseUrl, `/api/v1/holidays/${created.body.data.id}`, {
      headers: authHeaders(seed.tenantB, seed.managerB, "manager"),
    });

    assert.equal(listaB.status, 200);
    assert.equal(listaB.body.pagination.total, 0);
    assert.equal(detalheB.status, 404);
  });
});

test("[permissão] POST/PATCH sem holidays:manage → 403; GET com holidays:read → 200", async () => {
  await withHolidaysApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/holidays", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { month: 8, day: 1, name: "Feriado de gestão" },
    });

    const asViewerPost = await requestJson(baseUrl, "/api/v1/holidays", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.viewerA, "viewer"),
      body: { month: 10, day: 12, name: "Sem permissão" },
    });
    const asViewerPatch = await requestJson(baseUrl, `/api/v1/holidays/${created.body.data.id}`, {
      method: "PATCH",
      headers: authHeaders(seed.tenantA, seed.viewerA, "viewer"),
      body: { name: "Tentativa" },
    });
    const asViewerGet = await requestJson(baseUrl, "/api/v1/holidays", {
      headers: authHeaders(seed.tenantA, seed.viewerA, "viewer"),
    });

    assert.equal(asViewerPost.status, 403);
    assert.equal(asViewerPatch.status, 403);
    assert.equal(asViewerGet.status, 200);
  });
});

type SeedData = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly managerA: User;
  readonly managerB: User;
  readonly viewerA: User;
};

type HolidaysApiContext = {
  readonly baseUrl: string;
  readonly seed: SeedData;
};

async function withHolidaysApi(callback: (context: HolidaysApiContext) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";

  const [
    { createApp },
    { resetHolidayRuntimeForTests },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/holidays/index.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);

  resetHolidayRuntimeForTests();

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const seed = seedCoreSaas(core);
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  const baseUrl = await getBaseUrl(server);

  try {
    await callback({ baseUrl, seed });
  } finally {
    await closeServer(server);
    resetHolidayRuntimeForTests();
  }
}

function seedCoreSaas(service: {
  createTenant(input: { readonly name: string; readonly modules?: readonly string[] }): Tenant;
  createUser(input: { readonly tenantId: string; readonly name: string; readonly email: string; readonly roles: readonly string[] }): User;
}): SeedData {
  const tenantA = service.createTenant({
    name: "Tenant Holidays A",
    modules: ["dashboard", "work_orders", "master_data"],
  });
  const tenantB = service.createTenant({
    name: "Tenant Holidays B",
    modules: ["dashboard", "work_orders", "master_data"],
  });
  const managerA = service.createUser({
    tenantId: tenantA.id,
    name: "Manager A",
    email: "holidays-manager-a@example.com",
    roles: ["manager"],
  });
  const managerB = service.createUser({
    tenantId: tenantB.id,
    name: "Manager B",
    email: "holidays-manager-b@example.com",
    roles: ["manager"],
  });
  const viewerA = service.createUser({
    tenantId: tenantA.id,
    name: "Viewer A",
    email: "holidays-viewer-a@example.com",
    roles: ["viewer"],
  });

  return { tenantA, tenantB, managerA, managerB, viewerA };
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