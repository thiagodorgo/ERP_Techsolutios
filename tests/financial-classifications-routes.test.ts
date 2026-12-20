import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";

// B-LEG-M12-08 — contrato HTTP dos cadastros de classificação financeira (/api/v1/cost-centers e
// /api/v1/financial-categories). Cobre as permissões próprias read/create/update como AUTORIDADE
// de backend, o kind fechado, o 409 de nome
// duplicado e o isolamento por organização. Espelha o contrato de vehicle-types.

test("POST /api/v1/cost-centers cria e devolve 201 sem tenant_id; nome duplicado → 409", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/cost-centers", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Pátio Norte" },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.name, "Pátio Norte");
    assert.equal(created.body.data.isActive, true);
    assert.equal(created.body.data.tenant_id, undefined);

    const dup = await requestJson(baseUrl, "/api/v1/cost-centers", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Pátio Norte" },
    });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.reason, "duplicate_name");
  });
});

test("POST /api/v1/financial-categories exige kind fechado (ORIGEM|HISTORICO) → 400 invalid_kind", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const ok = await requestJson(baseUrl, "/api/v1/financial-categories", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Guincho", kind: "origem" },
    });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.data.kind, "ORIGEM");
    assert.equal(ok.body.data.kindLabel, "Origem das Contas");

    const bad = await requestJson(baseUrl, "/api/v1/financial-categories", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "X", kind: "banco" },
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.reason, "invalid_kind");
  });
});

test("[isolamento] POST em A não vaza para B (list de B não devolve; get de B → 404)", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/cost-centers", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Do A" },
    });
    const listB = await requestJson(baseUrl, "/api/v1/cost-centers", {
      headers: authHeaders(seed.tenantB, seed.managerB, "manager"),
    });
    assert.equal(listB.status, 200);
    assert.equal(listB.body.items.some((i: { id: string }) => i.id === created.body.data.id), false);

    const getB = await requestJson(baseUrl, `/api/v1/cost-centers/${created.body.data.id}`, {
      headers: authHeaders(seed.tenantB, seed.managerB, "manager"),
    });
    assert.equal(getB.status, 404);
  });
});

test("[permissão] GET sem cost_centers:read → 403; POST sem cost_centers:create → 403", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const asViewer = await requestJson(baseUrl, "/api/v1/cost-centers", {
      headers: authHeaders(seed.tenantA, seed.viewerA, "viewer"),
    });
    assert.equal(asViewer.status, 403);

    const asViewerPost = await requestJson(baseUrl, "/api/v1/cost-centers", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.viewerA, "viewer"),
      body: { name: "Inválido" },
    });
    assert.equal(asViewerPost.status, 403);
  });
});

test("T-B1/T-B3 [permissão] PATCH de centro só com cost_centers:read → 403", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/cost-centers", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Centro somente leitura" },
    });
    const patch = await requestJson(baseUrl, `/api/v1/cost-centers/${created.body.data.id}`, {
      method: "PATCH",
      headers: { ...authHeaders(seed.tenantA, seed.managerA, "manager"), "x-permissions": "cost_centers:read" },
      body: { isActive: false },
    });
    assert.equal(patch.status, 403);
  });
});

test("[permissão] GET sem financial_categories:read → 403; PATCH sem financial_categories:update → 403", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/financial-categories", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Origem X", kind: "ORIGEM" },
    });
    const asViewer = await requestJson(baseUrl, "/api/v1/financial-categories", {
      headers: authHeaders(seed.tenantA, seed.viewerA, "viewer"),
    });
    assert.equal(asViewer.status, 403);

    const patch = await requestJson(baseUrl, `/api/v1/financial-categories/${created.body.data.id}`, {
      method: "PATCH",
      headers: authHeaders(seed.tenantA, seed.viewerA, "viewer"),
      body: { isActive: false },
    });
    assert.equal(patch.status, 403);
  });
});

test("T-B3 [permissão] PATCH de categoria só com financial_categories:read → 403", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/financial-categories", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Origem somente leitura", kind: "ORIGEM" },
    });
    const patch = await requestJson(baseUrl, `/api/v1/financial-categories/${created.body.data.id}`, {
      method: "PATCH",
      headers: { ...authHeaders(seed.tenantA, seed.managerA, "manager"), "x-permissions": "financial_categories:read" },
      body: { isActive: false },
    });
    assert.equal(patch.status, 403);
  });
});

type SeedData = { readonly tenantA: Tenant; readonly tenantB: Tenant; readonly managerA: User; readonly managerB: User; readonly viewerA: User };
type ApiContext = { readonly baseUrl: string; readonly seed: SeedData };

async function withApi(callback: (context: ApiContext) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";

  const [{ createApp }, { resetFinancialClassificationRuntimeForTests }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] =
    await Promise.all([
      import("../src/app.js"),
      import("../src/modules/registry/financial-classifications/index.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);

  resetFinancialClassificationRuntimeForTests();

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const seed = seedCoreSaas(core);
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  const baseUrl = await getBaseUrl(server);

  try {
    await callback({ baseUrl, seed });
  } finally {
    await closeServer(server);
    resetFinancialClassificationRuntimeForTests();
  }
}

function seedCoreSaas(service: {
  createTenant(input: { readonly name: string; readonly modules?: readonly string[] }): Tenant;
  createUser(input: { readonly tenantId: string; readonly name: string; readonly email: string; readonly roles: readonly string[] }): User;
}): SeedData {
  const tenantA = service.createTenant({ name: "Tenant Classif A", modules: ["dashboard"] });
  const tenantB = service.createTenant({ name: "Tenant Classif B", modules: ["dashboard"] });
  const managerA = service.createUser({ tenantId: tenantA.id, name: "Manager A", email: "classif-manager-a@example.com", roles: ["manager"] });
  const managerB = service.createUser({ tenantId: tenantB.id, name: "Manager B", email: "classif-manager-b@example.com", roles: ["manager"] });
  const viewerA = service.createUser({ tenantId: tenantA.id, name: "Viewer A", email: "classif-viewer-a@example.com", roles: ["viewer"] });
  return { tenantA, tenantB, managerA, managerB, viewerA };
}

function authHeaders(tenant: Tenant, user: User, role: string): Record<string, string> {
  return { "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": role };
}

async function requestJson(baseUrl: string, path: string, options: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: unknown } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: { "content-type": "application/json", ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function getBaseUrl(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.notEqual(address, null);
  assert.notEqual(typeof address, "string");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}
