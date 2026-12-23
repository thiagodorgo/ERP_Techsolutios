import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";

// B-LEG-M12-03 (decisão 3 = recomendação A; decisão 10 = recomendação A) — contrato HTTP do cadastro
// de formas de pagamento (/api/v1/document-types). Cobre a permissão própria (document_types:read/
// manage, FIN/GEST) como AUTORIDADE de backend, o meio FIXO (soft-enum dos 6), o 409 de sigla
// duplicada e o isolamento por organização. Espelha o contrato de vehicle-types (mesma família de
// Cadastros), com a diferença de que a LEITURA também é restrita a finance/manager + admins.

test("POST /api/v1/document-types cria e devolve 201 com meio fixo normalizado, sigla maiúscula e sem tenant_id", async () => {
  await withDocumentTypesApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/document-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Pagamento instantâneo", shortName: "px", paymentMethod: "PIX" },
    });

    assert.equal(created.status, 201);
    assert.equal(created.body.data.name, "Pagamento instantâneo");
    assert.equal(created.body.data.shortName, "PX");
    assert.equal(created.body.data.paymentMethod, "pix");
    assert.equal(created.body.data.paymentMethodLabel, "PIX");
    assert.equal(created.body.data.isActive, true);
    assert.equal(created.body.data.code, null);
    assert.equal(created.body.data.tenant_id, undefined);
    assert.equal(created.body.data.tenantId, undefined);
    assert.ok(created.body.data.id);
  });
});

test("GET /api/v1/document-types pagina e devolve items + pagination (sem data wrapper)", async () => {
  await withDocumentTypesApi(async ({ baseUrl, seed }) => {
    await requestJson(baseUrl, "/api/v1/document-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Dinheiro", shortName: "DN", paymentMethod: "cash" },
    });
    await requestJson(baseUrl, "/api/v1/document-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Cheque", shortName: "CH", paymentMethod: "check" },
    });

    const listed = await requestJson(baseUrl, "/api/v1/document-types?limit=1", {
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
    });

    assert.equal(listed.status, 200);
    assert.equal(listed.body.items.length, 1);
    assert.equal(listed.body.pagination.total, 2);
    assert.equal(listed.body.pagination.limit, 1);
    assert.equal(listed.body.pagination.offset, 0);
  });
});

test("GET /api/v1/document-types/:documentTypeId devolve a forma", async () => {
  await withDocumentTypesApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/document-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Boleto", shortName: "BL", paymentMethod: "boleto" },
    });
    const detailed = await requestJson(baseUrl, `/api/v1/document-types/${created.body.data.id}`, {
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
    });

    assert.equal(detailed.status, 200);
    assert.equal(detailed.body.data.id, created.body.data.id);
    assert.equal(detailed.body.data.name, "Boleto");
  });
});

test("PATCH /api/v1/document-types/:documentTypeId atualiza meio/nome/sigla/situação", async () => {
  await withDocumentTypesApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/document-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Cartão", shortName: "CC", paymentMethod: "card" },
    });
    const patched = await requestJson(baseUrl, `/api/v1/document-types/${created.body.data.id}`, {
      method: "PATCH",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Cartão de crédito", shortName: "CD", paymentMethod: "card", isActive: false },
    });

    assert.equal(patched.status, 200);
    assert.equal(patched.body.data.name, "Cartão de crédito");
    assert.equal(patched.body.data.shortName, "CD");
    assert.equal(patched.body.data.paymentMethod, "card");
    assert.equal(patched.body.data.isActive, false);
  });
});

test("POST meio inválido (string livre) ou ausente → 400 invalid_payment_method", async () => {
  await withDocumentTypesApi(async ({ baseUrl, seed }) => {
    const invalid = await requestJson(baseUrl, "/api/v1/document-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "X", shortName: "XX", paymentMethod: "DINHEIRO" },
    });
    const missing = await requestJson(baseUrl, "/api/v1/document-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Sem meio", shortName: "XX" },
    });

    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.reason, "invalid_payment_method");
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error.reason, "invalid_payment_method");
  });
});

test("POST sigla duplicada na MESMA organização → 409; em OUTRA organização → 201", async () => {
  await withDocumentTypesApi(async ({ baseUrl, seed }) => {
    const first = await requestJson(baseUrl, "/api/v1/document-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "PIX", shortName: "PX", paymentMethod: "pix" },
    });
    const duplicate = await requestJson(baseUrl, "/api/v1/document-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "PIX de novo", shortName: "PX", paymentMethod: "pix" },
    });
    const otherTenant = await requestJson(baseUrl, "/api/v1/document-types", {
      method: "POST",
      headers: authHeaders(seed.tenantB, seed.managerB, "manager"),
      body: { name: "PIX", shortName: "PX", paymentMethod: "pix" },
    });

    assert.equal(first.status, 201);
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.error.reason, "duplicate_short_name");
    assert.equal(otherTenant.status, 201);
  });
});

test("[isolamento] GET de outro tenant → 404; PATCH de outro tenant → 404", async () => {
  await withDocumentTypesApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/document-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Forma exclusiva", shortName: "FE", paymentMethod: "cash" },
    });
    const foreignGet = await requestJson(baseUrl, `/api/v1/document-types/${created.body.data.id}`, {
      headers: authHeaders(seed.tenantB, seed.managerB, "manager"),
    });
    const foreignPatch = await requestJson(baseUrl, `/api/v1/document-types/${created.body.data.id}`, {
      method: "PATCH",
      headers: authHeaders(seed.tenantB, seed.managerB, "manager"),
      body: { name: "invasor" },
    });

    assert.equal(foreignGet.status, 404);
    assert.equal(foreignPatch.status, 404);
  });
});

test("[permissão] leitura é FIN/GEST: manager e finance LÊEM (200); operator/viewer sem document_types:read → 403", async () => {
  await withDocumentTypesApi(async ({ baseUrl, seed }) => {
    const asManager = await requestJson(baseUrl, "/api/v1/document-types", {
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
    });
    const asFinance = await requestJson(baseUrl, "/api/v1/document-types", {
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
    });
    const asOperator = await requestJson(baseUrl, "/api/v1/document-types", {
      headers: authHeaders(seed.tenantA, seed.operatorA, "operator"),
    });
    const asViewer = await requestJson(baseUrl, "/api/v1/document-types", {
      headers: authHeaders(seed.tenantA, seed.viewerA, "viewer"),
    });

    assert.equal(asManager.status, 200);
    assert.equal(asFinance.status, 200);
    assert.equal(asOperator.status, 403);
    assert.equal(asViewer.status, 403);
  });
});

test("[permissão] POST/PATCH sem document_types:manage → 403 (prova de que a escrita exige manage, não read)", async () => {
  await withDocumentTypesApi(async ({ baseUrl, seed }) => {
    const asOperator = await requestJson(baseUrl, "/api/v1/document-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.operatorA, "operator"),
      body: { name: "Sem permissão", shortName: "SP", paymentMethod: "cash" },
    });
    const unauthenticated = await requestJson(baseUrl, "/api/v1/document-types", {
      method: "POST",
      body: { name: "Anônimo", shortName: "AN", paymentMethod: "cash" },
    });
    const created = await requestJson(baseUrl, "/api/v1/document-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "PIX", shortName: "PX", paymentMethod: "pix" },
    });
    const asViewer = await requestJson(baseUrl, `/api/v1/document-types/${created.body.data.id}`, {
      method: "PATCH",
      headers: authHeaders(seed.tenantA, seed.viewerA, "viewer"),
      body: { paymentMethod: "cash" },
    });

    assert.equal(asOperator.status, 403);
    assert.equal(unauthenticated.status, 403);
    assert.equal(asViewer.status, 403);
  });
});

test("[permissão] finance (FIN) pode criar e gerir como o manager (read/manage)", async () => {
  await withDocumentTypesApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/document-types", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: { name: "Transferência", shortName: "TR", paymentMethod: "transfer" },
    });
    assert.equal(created.status, 201);
    const patched = await requestJson(baseUrl, `/api/v1/document-types/${created.body.data.id}`, {
      method: "PATCH",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: { isActive: false },
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.data.isActive, false);
  });
});

type SeedData = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly managerA: User;
  readonly managerB: User;
  readonly financeA: User;
  readonly operatorA: User;
  readonly viewerA: User;
};

type DocumentTypesApiContext = {
  readonly baseUrl: string;
  readonly seed: SeedData;
};

async function withDocumentTypesApi(callback: (context: DocumentTypesApiContext) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";

  const [
    { createApp },
    { resetDocumentTypeRuntimeForTests },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/document-types/index.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);

  resetDocumentTypeRuntimeForTests();

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const seed = seedCoreSaas(core);
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  const baseUrl = await getBaseUrl(server);

  try {
    await callback({ baseUrl, seed });
  } finally {
    await closeServer(server);
    resetDocumentTypeRuntimeForTests();
  }
}

function seedCoreSaas(service: {
  createTenant(input: { readonly name: string; readonly modules?: readonly string[] }): Tenant;
  createUser(input: { readonly tenantId: string; readonly name: string; readonly email: string; readonly roles: readonly string[] }): User;
}): SeedData {
  const tenantA = service.createTenant({
    name: "Tenant Document Types A",
    modules: ["dashboard", "work_orders"],
  });
  const tenantB = service.createTenant({
    name: "Tenant Document Types B",
    modules: ["dashboard", "work_orders"],
  });
  const managerA = service.createUser({
    tenantId: tenantA.id,
    name: "Manager A",
    email: "document-types-manager-a@example.com",
    roles: ["manager"],
  });
  const managerB = service.createUser({
    tenantId: tenantB.id,
    name: "Manager B",
    email: "document-types-manager-b@example.com",
    roles: ["manager"],
  });
  const financeA = service.createUser({
    tenantId: tenantA.id,
    name: "Finance A",
    email: "document-types-finance-a@example.com",
    roles: ["finance"],
  });
  const operatorA = service.createUser({
    tenantId: tenantA.id,
    name: "Operator A",
    email: "document-types-operator-a@example.com",
    roles: ["operator"],
  });
  const viewerA = service.createUser({
    tenantId: tenantA.id,
    name: "Viewer A",
    email: "document-types-viewer-a@example.com",
    roles: ["viewer"],
  });

  return { tenantA, tenantB, managerA, managerB, financeA, operatorA, viewerA };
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
