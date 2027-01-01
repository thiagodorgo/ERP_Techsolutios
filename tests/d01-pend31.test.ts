import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import { PrismaGeographicCodeRepository } from "../src/modules/registry/geographic-codes/geographic-code-prisma.repository.js";
import { InMemoryGeographicCodeRepository } from "../src/modules/registry/geographic-codes/geographic-code.repository.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";

test("P-CIDADES: Prisma desempata versões e cópias pelo id antes de paginar", async () => {
  let order: unknown;
  const repository = new PrismaGeographicCodeRepository({ geographicCode: {
    findMany: async (args: { orderBy: unknown }) => { order = args.orderBy; return []; },
    count: async () => 0,
  } } as unknown as PrismaClient);
  await repository.list({ tenantId: randomUUID(), limit: 1, offset: 1 });
  assert.deepEqual(order, [{ name: "asc" }, { code: "asc" }, { version: "asc" }, { id: "asc" }]);
});

test("P-CIDADES: memória pagina versões na mesma ordem estável", async () => {
  const repository = new InMemoryGeographicCodeRepository();
  const tenantId = randomUUID();
  for (const version of ["2027", "2025", "2026"]) await repository.create({
    rlsTenantId: tenantId, tenantId, kind: "MUNICIPIO", name: "Cidade", code: "3550308", version,
  });
  const versions: string[] = [];
  for (let offset = 0; offset < 3; offset++) {
    const page = await repository.list({ tenantId, limit: 1, offset });
    versions.push(page.items[0]!.version);
    assert.equal(page.total, 3);
  }
  assert.deepEqual(versions, ["2025", "2026", "2027"]);
});

test("P-USERS: rota entrega páginas estáveis, total e página vazia", async () => {
  process.env.LOG_LEVEL = "silent";
  const { createApp } = await import("../src/app.js");
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const { id: tenantId } = registry.createTenant({ name: "Organização de teste" });
  const actor = registry.createUser({ tenantId, name: "Admin", email: "admin@example.invalid", roles: ["tenant_admin"] });
  for (let i = 0; i < 24; i++) registry.createUser({ tenantId, name: `Pessoa ${String(i).padStart(2, "0")}`, email: `p${i}@example.invalid`, roles: ["operator"] });
  const server = createApp(new MemoryCoreSaasAdapter(registry)).listen(0, "127.0.0.1");
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const get = async (query: string) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/users${query}`, {
      headers: { "x-tenant-id": tenantId, "x-user-id": actor.id, "x-role": "tenant_admin" },
    });
    return { status: response.status, body: await response.json() as { data: { id: string; name: string }[]; pagination: { limit: number; offset: number; total: number } } };
  };
  try {
    const first = await get("?limit=10&offset=0");
    assert.equal(first.status, 200);
    assert.equal(first.body.data.length, 10);
    assert.deepEqual(first.body.pagination, { limit: 10, offset: 0, total: 25 });
    const second = await get("?limit=10&offset=10");
    const third = await get("?limit=10&offset=20");
    assert.equal(second.body.data.length, 10);
    assert.equal(third.body.data.length, 5);
    assert.equal(new Set([...first.body.data, ...second.body.data, ...third.body.data].map(({ id }) => id)).size, 25);
    assert.deepEqual((await get("?limit=10&offset=25")).body.data, []);
    assert.equal((await get("")).body.data.length, 20);
    const found = await get("?search=Pessoa%2023&limit=1");
    assert.deepEqual(found.body.data.map(({ name }) => name), ["Pessoa 23"]);
    assert.deepEqual(found.body.pagination, { limit: 1, offset: 0, total: 1 });
    assert.equal((await get("?search=P23%40EXAMPLE.INVALID")).body.pagination.total, 1);
    for (const query of ["?limit=0", "?limit=101", "?offset=-1", "?offset=1.5", "?limit=1&limit=2"]) {
      assert.equal((await get(query)).status, 400, query);
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
