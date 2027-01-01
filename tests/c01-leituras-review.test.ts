import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { createApp } from "../src/app.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { grantOrganizationScope } from "./helpers/organization-scope.js";

process.env.VITE_USE_MOCKS = "false";
const { fetchCommissionCalculations } = await import("../frontend/src/modules/finance/commissions/commissions.service.js");
const context = { tenantId: "synthetic-org", token: "synthetic-token" };

test("C-01: busca de operador encontra nomes além dos oito primeiros antes de paginar", async () => {
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = registry.createTenant({ name: "Organização sintética" });
  const admin = registry.createUser({ tenantId: tenant.id, name: "Admin", email: "admin@example.invalid", roles: ["tenant_admin"] });
  await grantOrganizationScope(tenant.id, admin.id);
  for (let i = 0; i < 12; i++) registry.createUser({ tenantId: tenant.id, name: `Pessoa ${i}`, email: `p${i}@example.invalid`, roles: ["viewer"] });
  const targets = ["Z Operador Alvo A", "Z Operador Alvo B"].map((name, i) => registry.createUser({ tenantId: tenant.id, name, email: `alvo${i}@example.invalid`, roles: ["viewer"] }));
  const server = createApp(new MemoryCoreSaasAdapter(registry)).listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/users`;
    const headers = { "x-user-id": admin.id, "x-tenant-id": tenant.id, "x-role": "tenant_admin" };
    const read = async (query: string) => {
      const response = await fetch(`${base}?${query}`, { headers });
      assert.equal(response.status, 200);
      return response.json() as Promise<{ data: { id: string }[]; pagination: { total: number; limit: number; offset: number } }>;
    };
    const all = await read("limit=8");
    assert.equal(all.data.length, 8);
    assert.equal(all.pagination.total, 15);
    const found = await read("limit=8&search=OPERADOR%20ALVO");
    assert.deepEqual(found.data.map((user) => user.id), targets.map((user) => user.id), "a busca deve encontrar os operadores que ficam depois dos oito primeiros");
    assert.equal(found.pagination.total, 2);
    const next = await read("limit=1&offset=1&search=%20Operador%20Alvo%20");
    assert.deepEqual(next.data.map((user) => user.id), [targets[1]!.id]);
    assert.deepEqual(next.pagination, { total: 2, limit: 1, offset: 1 });
    const email = await read("limit=8&search=alvo1%40example.invalid");
    assert.deepEqual(email.data.map((user) => user.id), [targets[1]!.id]);
    const empty = await read("limit=8&search=nome-inexistente");
    assert.deepEqual(empty.data, []);
    assert.equal(empty.pagination.total, 0);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

for (const fault of ["duplicate", "empty-tail"] as const) {
  test(`C-02: remunerações recusam ${fault} sem publicar soma incompleta`, async () => {
    const previousFetch = globalThis.fetch;
    const offsets: number[] = [];
    globalThis.fetch = (async (input) => {
      const url = new URL(String(input), "http://localhost");
      const offset = Number(url.searchParams.get("offset"));
      offsets.push(offset);
      assert.equal(url.searchParams.get("from"), "2026-12-01");
      const count = offset > 0 && fault === "empty-tail" ? 0 : 2;
      const items = Array.from({ length: count }, (_, i) => ({ id: `calc-${i}`, amount: 25, status: "pending" }));
      return Response.json({ items, pagination: { total: 4, limit: 2, offset } });
    }) as typeof fetch;
    try {
      const result = await fetchCommissionCalculations(context, { from: "2026-12-01" });
      assert.equal(result.items.reduce((sum, item) => sum + item.amount, 0), 0, "consulta inválida não pode publicar valor monetário");
      assert.equal(result.source, "fallback");
      assert.deepEqual(result.items, []);
      assert.deepEqual(offsets, [0, 2]);
    } finally { globalThis.fetch = previousFetch; }
  });
}
