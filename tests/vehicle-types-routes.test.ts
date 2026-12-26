import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";

// B-LEG-M12-06 (D-MIG-TIPOS-VEICULO-A-E-B) — contrato HTTP do cadastro de tipos de veículo
// (/api/v1/vehicle-types). Cobre a permissão própria (vehicle_types:read/manage) como AUTORIDADE de
// backend, a categoria FIXA, o 409 de nome duplicado e o isolamento por organização. Espelha o
// contrato de service-catalog (mesma família de Cadastros).

test("POST /api/v1/vehicle-types cria e devolve 201 com categoria fixa normalizada e sem tenant_id", async () => {
  await withVehicleTypesApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/vehicle-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Automóvel de passeio", category: "car" },
    });

    assert.equal(created.status, 201);
    assert.equal(created.body.data.name, "Automóvel de passeio");
    assert.equal(created.body.data.category, "CAR");
    assert.equal(created.body.data.categoryLabel, "Automóvel");
    assert.equal(created.body.data.isActive, true);
    assert.equal(created.body.data.description, null);
    assert.equal(created.body.data.tenant_id, undefined);
    assert.equal(created.body.data.tenantId, undefined);
    assert.ok(created.body.data.id);
  });
});

test("GET /api/v1/vehicle-types pagina e devolve items + pagination (sem data wrapper)", async () => {
  await withVehicleTypesApi(async ({ baseUrl, seed }) => {
    await requestJson(baseUrl, "/api/v1/vehicle-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Moto", category: "MOTORCYCLE" },
    });
    await requestJson(baseUrl, "/api/v1/vehicle-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Caminhão", category: "TRUCK" },
    });

    const listed = await requestJson(baseUrl, "/api/v1/vehicle-types?limit=1", {
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
    });

    assert.equal(listed.status, 200);
    assert.equal(listed.body.items.length, 1);
    assert.equal(listed.body.pagination.total, 2);
    assert.equal(listed.body.pagination.limit, 1);
    assert.equal(listed.body.pagination.offset, 0);
  });
});

test("GET /api/v1/vehicle-types/:vehicleTypeId devolve o tipo", async () => {
  await withVehicleTypesApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/vehicle-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Bicicleta motorizada", category: "MOTORCYCLE" },
    });
    const detailed = await requestJson(baseUrl, `/api/v1/vehicle-types/${created.body.data.id}`, {
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
    });

    assert.equal(detailed.status, 200);
    assert.equal(detailed.body.data.id, created.body.data.id);
    assert.equal(detailed.body.data.name, "Bicicleta motorizada");
  });
});

test("PATCH /api/v1/vehicle-types/:vehicleTypeId atualiza categoria/descrição/situação", async () => {
  await withVehicleTypesApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/vehicle-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Utilitário", category: "CAR" },
    });
    const patched = await requestJson(baseUrl, `/api/v1/vehicle-types/${created.body.data.id}`, {
      method: "PATCH",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { category: "truck", description: "Pesado", isActive: false },
    });

    assert.equal(patched.status, 200);
    assert.equal(patched.body.data.category, "TRUCK");
    assert.equal(patched.body.data.description, "Pesado");
    assert.equal(patched.body.data.isActive, false);
  });
});

test("POST categoria inválida (string livre) → 400 invalid_category", async () => {
  await withVehicleTypesApi(async ({ baseUrl, seed }) => {
    const invalid = await requestJson(baseUrl, "/api/v1/vehicle-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "X", category: "MOTO" },
    });
    const missing = await requestJson(baseUrl, "/api/v1/vehicle-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Sem categoria" },
    });

    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.reason, "invalid_category");
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error.reason, "invalid_category");
  });
});

test("POST nome duplicado na MESMA organização → 409; em OUTRA organização → 201", async () => {
  await withVehicleTypesApi(async ({ baseUrl, seed }) => {
    const first = await requestJson(baseUrl, "/api/v1/vehicle-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Caminhão Baú", category: "TRUCK" },
    });
    const duplicate = await requestJson(baseUrl, "/api/v1/vehicle-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Caminhão Baú", category: "TRUCK" },
    });
    const otherTenant = await requestJson(baseUrl, "/api/v1/vehicle-types", {
      method: "POST",
      headers: authHeaders(seed.tenantB, seed.managerB, "manager"),
      body: { name: "Caminhão Baú", category: "TRUCK" },
    });

    assert.equal(first.status, 201);
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.error.reason, "vehicle_type_name_exists");
    assert.equal(otherTenant.status, 201);
  });
});

test("[isolamento] GET de outro tenant → 404; PATCH de outro tenant → 404", async () => {
  await withVehicleTypesApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/vehicle-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Tipo exclusivo", category: "CAR" },
    });
    const foreignGet = await requestJson(baseUrl, `/api/v1/vehicle-types/${created.body.data.id}`, {
      headers: authHeaders(seed.tenantB, seed.managerB, "manager"),
    });
    const foreignPatch = await requestJson(baseUrl, `/api/v1/vehicle-types/${created.body.data.id}`, {
      method: "PATCH",
      headers: authHeaders(seed.tenantB, seed.managerB, "manager"),
      body: { name: "invasor" },
    });

    assert.equal(foreignGet.status, 404);
    assert.equal(foreignPatch.status, 404);
  });
});

test("[permissão] POST sem vehicle_types:manage → 403; GET sem headers → 403; viewer LÊ → 200", async () => {
  await withVehicleTypesApi(async ({ baseUrl, seed }) => {
    const asOperator = await requestJson(baseUrl, "/api/v1/vehicle-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.operatorA, "operator"),
      body: { name: "Tipo sem permissão", category: "CAR" },
    });
    const unauthenticated = await requestJson(baseUrl, "/api/v1/vehicle-types", {
      method: "POST",
      body: { name: "Tipo anônimo", category: "CAR" },
    });
    const asViewer = await requestJson(baseUrl, "/api/v1/vehicle-types", {
      headers: authHeaders(seed.tenantA, seed.viewerA, "viewer"),
    });

    assert.equal(asOperator.status, 403);
    assert.equal(unauthenticated.status, 403);
    assert.equal(asViewer.status, 200);
    assert.ok(Array.isArray(asViewer.body.items));
  });
});


test("[permissão] PATCH sem vehicle_types:manage → 403 (prova de que o PATCH exige manage, não read)", async () => {
  await withVehicleTypesApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/vehicle-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Pickup", category: "CAR" },
    });
    const patchPath = "/api/v1/vehicle-types/" + created.body.data.id;
    const asViewer = await requestJson(baseUrl, patchPath, {
      method: "PATCH",
      headers: authHeaders(seed.tenantA, seed.viewerA, "viewer"),
      body: { category: "TRUCK" },
    });
    const asOperator = await requestJson(baseUrl, patchPath, {
      method: "PATCH",
      headers: authHeaders(seed.tenantA, seed.operatorA, "operator"),
      body: { category: "TRUCK" },
    });

    assert.equal(asViewer.status, 403);
    assert.equal(asOperator.status, 403);
  });
});
type SeedData = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly managerA: User;
  readonly managerB: User;
  readonly operatorA: User;
  readonly viewerA: User;
};

type VehicleTypesApiContext = {
  readonly baseUrl: string;
  readonly seed: SeedData;
};

async function withVehicleTypesApi(callback: (context: VehicleTypesApiContext) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";

  const [
    { createApp },
    { resetVehicleTypeRuntimeForTests },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/vehicle-types/index.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);

  resetVehicleTypeRuntimeForTests();

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const seed = seedCoreSaas(core);
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  const baseUrl = await getBaseUrl(server);

  try {
    await callback({ baseUrl, seed });
  } finally {
    await closeServer(server);
    resetVehicleTypeRuntimeForTests();
  }
}

function seedCoreSaas(service: {
  createTenant(input: { readonly name: string; readonly modules?: readonly string[] }): Tenant;
  createUser(input: { readonly tenantId: string; readonly name: string; readonly email: string; readonly roles: readonly string[] }): User;
}): SeedData {
  const tenantA = service.createTenant({
    name: "Tenant Vehicle Types A",
    modules: ["dashboard", "work_orders"],
  });
  const tenantB = service.createTenant({
    name: "Tenant Vehicle Types B",
    modules: ["dashboard", "work_orders"],
  });
  const managerA = service.createUser({
    tenantId: tenantA.id,
    name: "Manager A",
    email: "vehicle-types-manager-a@example.com",
    roles: ["manager"],
  });
  const managerB = service.createUser({
    tenantId: tenantB.id,
    name: "Manager B",
    email: "vehicle-types-manager-b@example.com",
    roles: ["manager"],
  });
  const operatorA = service.createUser({
    tenantId: tenantA.id,
    name: "Operator A",
    email: "vehicle-types-operator-a@example.com",
    roles: ["operator"],
  });
  const viewerA = service.createUser({
    tenantId: tenantA.id,
    name: "Viewer A",
    email: "vehicle-types-viewer-a@example.com",
    roles: ["viewer"],
  });

  return { tenantA, tenantB, managerA, managerB, operatorA, viewerA };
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
