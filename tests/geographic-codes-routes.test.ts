import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { resetGeographicCodeRuntimeForTests } from "../src/modules/registry/geographic-codes/geographic-code.service.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";

type Seed = { tenantA: Tenant; tenantB: Tenant; adminA: User; adminB: User };

test("contrato geographic-codes: 403 sem geographic:read; 403 sem geographic:manage", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const noPermission = legacyHeaders(seed.tenantA, seed.adminA, "manager", ["dashboard:read"]);
    const readOnly = legacyHeaders(seed.tenantA, seed.adminA, "manager", ["geographic:read"]);

    const denied = await requestJson(baseUrl, "/api/v1/geographic-codes", { headers: noPermission });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error.reason, "permission_required");

    const postDenied = await requestJson(baseUrl, "/api/v1/geographic-codes", {
      method: "POST",
      headers: readOnly,
      body: { kind: "MUNICIPIO", code: "3550308", name: "São Paulo", uf: "SP", version: "2025" },
    });
    assert.equal(postDenied.status, 403);
  });
});

test("contrato geographic-codes: lista com geographic:read e isolamento por tenant", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const adminA = legacyHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["geographic:read", "geographic:manage"]);
    const adminB = legacyHeaders(seed.tenantB, seed.adminB, "tenant_admin", ["geographic:read", "geographic:manage"]);

    const created = await requestJson(baseUrl, "/api/v1/geographic-codes", {
      method: "POST",
      headers: adminA,
      body: { kind: "MUNICIPIO", code: "3550308", name: "São Paulo", uf: "SP", version: "2025" },
    });
    assert.equal(created.status, 201);
    const createdId = created.body.data.id;

    const listA = await requestJson(baseUrl, "/api/v1/geographic-codes", { headers: adminA });
    assert.equal(listA.status, 200);
    assert.equal(listA.body.items.length, 1);
    assert.equal(listA.body.items[0].name, "São Paulo");

    const listB = await requestJson(baseUrl, "/api/v1/geographic-codes", { headers: adminB });
    assert.equal(listB.status, 200);
    assert.equal(listB.body.items.length, 0);

    const getB = await requestJson(baseUrl, `/api/v1/geographic-codes/${createdId}`, { headers: adminB });
    assert.equal(getB.status, 404);
  });
});

test("contrato CEP: sem permissão de perfil (liberado por tela) e 400 para CEP inválido (com permissão)", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const noPermission = legacyHeaders(seed.tenantA, seed.adminA, "manager", ["dashboard:read"]);
    const withoutProfile = await requestJson(baseUrl, "/api/v1/geo/cep/123", { headers: noPermission });
    assert.equal(withoutProfile.status, 400, "D-DONO-2612-CEP-POR-TELA: sem permissão nenhuma a rota atende");

    const canRead = legacyHeaders(seed.tenantA, seed.adminA, "manager", ["geographic:read"]);
    const invalid = await requestJson(baseUrl, "/api/v1/geo/cep/123", { headers: canRead });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.reason, "invalid_cep");
  });
});

async function withApi(callback: (context: { baseUrl: string; seed: Seed }) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  resetGeographicCodeRuntimeForTests();

  const { createApp } = await import("../src/app.js");
  const service = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const seed = seedCoreSaas(service);
  const app = createApp(new MemoryCoreSaasAdapter(service));
  const server = app.listen(0);
  const baseUrl = await getBaseUrl(server);

  try {
    await callback({ baseUrl, seed });
  } finally {
    await closeServer(server);
  }
}

function seedCoreSaas(service: CoreSaasRegistry): Seed {
  const tenantA = service.createTenant({ name: "Geo Tenant A" });
  const tenantB = service.createTenant({ name: "Geo Tenant B" });
  const adminA = service.createUser({ tenantId: tenantA.id, name: "Geo Admin A", email: "geo-admin-a@example.com", roles: ["tenant_admin"] });
  const adminB = service.createUser({ tenantId: tenantB.id, name: "Geo Admin B", email: "geo-admin-b@example.com", roles: ["tenant_admin"] });
  return { tenantA, tenantB, adminA, adminB };
}

function legacyHeaders(tenant: Tenant, user: User, role: string, permissions: readonly string[]): Record<string, string> {
  return {
    "x-tenant-id": tenant.id,
    "x-user-id": user.id,
    "x-role": role,
    ...(permissions.length ? { "x-permissions": permissions.join(",") } : {}),
  };
}

async function requestJson(baseUrl: string, path: string, options: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: { "content-type": "application/json", ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  return { status: response.status, body: await response.json() };
}

async function getBaseUrl(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.notEqual(address, null);
  assert.notEqual(typeof address, "string");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}