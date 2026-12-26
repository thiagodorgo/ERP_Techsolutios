import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";
import { FILIAL_COMPLETA } from "./helpers/filial-completa.js";

test("B-LEG-M12-04: contrato HTTP cria UOP, filtra pelo patio e nao expoe tenant", async () => {
  await withBranchApi(async ({ baseUrl, seed, registerYard }) => {
    const company = await requestJson(baseUrl, "/api/v1/branches", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { ...FILIAL_COMPLETA, name: "Empresa Centro", code: "FIL-1", kind: "FILIAL" },
    });
    const sector = await requestJson(baseUrl, "/api/v1/branches", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Setor Centro", code: "SET-1", kind: "SETOR", parent_branch_id: company.body.data.id },
    });
    const yardId = randomUUID();
    registerYard(seed.tenantA.id, yardId, company.body.data.id);
    const uop = await requestJson(baseUrl, "/api/v1/branches", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Unidade Operacional", code: "UOP-1", kind: "UOP", parent_branch_id: sector.body.data.id, yard_id: yardId },
    });
    const listed = await requestJson(baseUrl, `/api/v1/branches?kind=UOP&yard_id=${yardId}`, {
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
    });

    assert.equal(sector.status, 201);
    assert.equal(uop.status, 201);
    assert.equal(uop.body.data.kind, "UOP");
    assert.equal(uop.body.data.parentBranchId, sector.body.data.id);
    assert.equal(uop.body.data.yardId, yardId);
    assert.equal(uop.body.data.tenantId, undefined);
    assert.deepEqual(listed.body.items.map((item: { id: string }) => item.id), [uop.body.data.id]);
  });
});

test("B-LEG-M12-04: rota recusa UOP de outro tenant e escrita sem permissao", async () => {
  await withBranchApi(async ({ baseUrl, seed, registerYard }) => {
    const company = await requestJson(baseUrl, "/api/v1/branches", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { ...FILIAL_COMPLETA, name: "Empresa A", code: "FIL-A", kind: "FILIAL" },
    });
    const sector = await requestJson(baseUrl, "/api/v1/branches", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { name: "Setor A", code: "SET-A", kind: "SETOR", parent_branch_id: company.body.data.id },
    });
    const yardId = randomUUID();
    registerYard(seed.tenantA.id, yardId, company.body.data.id);
    const crossTenant = await requestJson(baseUrl, "/api/v1/branches", {
      method: "POST",
      headers: authHeaders(seed.tenantB, seed.managerB, "manager"),
      body: { name: "UOP forjada", code: "UOP-X", kind: "UOP", parent_branch_id: sector.body.data.id, yard_id: yardId },
    });
    const forbidden = await requestJson(baseUrl, "/api/v1/branches", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.operatorA, "operator"),
      body: { ...FILIAL_COMPLETA, name: "Sem poder", code: "NOPE", kind: "FILIAL" },
    });

    assert.equal(crossTenant.status, 422);
    assert.equal(crossTenant.body.error.reason, "uop_scope_mismatch");
    assert.equal(forbidden.status, 403);
  });
});

type Seed = { tenantA: Tenant; tenantB: Tenant; managerA: User; managerB: User; operatorA: User };

async function withBranchApi(callback: (context: {
  readonly baseUrl: string;
  readonly seed: Seed;
  readonly registerYard: (tenantId: string, yardId: string, branchId?: string) => void;
}) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [{ createApp }, branches, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/branches/index.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  branches.resetBranchRuntimeForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = core.createTenant({ name: "Organizacao A", modules: ["dashboard"] });
  const tenantB = core.createTenant({ name: "Organizacao B", modules: ["dashboard"] });
  const managerA = core.createUser({ tenantId: tenantA.id, name: "Gestor A", email: "gestor-a@example.com", roles: ["manager"] });
  const managerB = core.createUser({ tenantId: tenantB.id, name: "Gestor B", email: "gestor-b@example.com", roles: ["manager"] });
  const operatorA = core.createUser({ tenantId: tenantA.id, name: "Operador A", email: "operador-a@example.com", roles: ["operator"] });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  const baseUrl = await getBaseUrl(server);
  try {
    await callback({
      baseUrl,
      seed: { tenantA, tenantB, managerA, managerB, operatorA },
      registerYard: (tenantId, yardId, branchId) => branches.getMemoryBranchRepositoryForTests().registerYardForTests(tenantId, yardId, branchId),
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    branches.resetBranchRuntimeForTests();
  }
}

function authHeaders(tenant: Tenant, user: User, role: string): Record<string, string> {
  return { "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": role };
}

async function requestJson(baseUrl: string, route: string, options: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: unknown } = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    method: options.method ?? "GET",
    headers: { "content-type": "application/json", ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function getBaseUrl(server: Server): Promise<string> {
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}
