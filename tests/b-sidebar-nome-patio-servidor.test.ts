import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { meOnlyYardField, resolveOnlyYardActor } from "../src/modules/auth/routes/me.routes.js";
import type { PersistedUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { InMemoryYardRepository } from "../src/modules/yard/yard.repository.js";
import { YardService } from "../src/modules/yard/yard.service.js";

// B-SIDEBAR-NOME-PATIO — `GET /me` diz o nome do pátio de quem só alcança um (`onlyYard`). É o recorte da lista de pátios:
// nunca o de outra organização, nunca um fora do alcance.

const repository = new InMemoryYardRepository();
const ORG_A = randomUUID();
const ORG_B = randomUUID();
const BRANCH = randomUUID();
const scopes = new Map<string, PersistedUserAccessScope[]>();
const service = new YardService(repository, { listByUserForTenant: async (userId, tenantId) => scopes.get(`${tenantId}|${userId}`) ?? [] });

const create = (tenantId: string, name: string, active = true) =>
  repository.createYard({ tenantId, branchId: BRANCH, name, address: "Rua Um, 1", timezone: "America/Sao_Paulo", active } as never);
const actor = (tenantId: string, userId: string) => ({ tenantId, userId, roles: [], permissions: [] });

test("onlyYard: um pátio alcançável dá o nome; nenhum ou vários, null; nada de outra organização", async () => {
  const first = await create(ORG_A, "Pátio A1");
  await create(ORG_A, "Pátio A2");
  await create(ORG_A, "Pátio A desativado", false);
  const other = await create(ORG_B, "Pátio B1");

  const [whole, restricted, none, foreign] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  scopes.set(`${ORG_A}|${whole}`, [{ scope_type: "ORGANIZATION" }]);
  scopes.set(`${ORG_A}|${restricted}`, [{ scope_type: "YARD", yard_id: first.id }]);
  scopes.set(`${ORG_A}|${foreign}`, [{ scope_type: "YARD", yard_id: other.id }]);
  scopes.set(`${ORG_B}|${whole}`, [{ scope_type: "ORGANIZATION" }]);

  assert.equal(await service.onlyReachableYard(actor(ORG_A, whole)), null, "dois pátios ativos: vale o nome da organização");
  assert.deepEqual(await service.onlyReachableYard(actor(ORG_A, restricted)), { id: first.id, name: "Pátio A1" });
  assert.equal(await service.onlyReachableYard(actor(ORG_A, none)), null);
  assert.equal(await service.onlyReachableYard(actor(ORG_A, foreign)), null, "o alcance gravado num pátio de outra organização não o revela");
  assert.equal(await service.onlyReachableYard(actor(ORG_B, restricted)), null, "o alcance de uma organização não vale na outra");
  assert.deepEqual(await service.onlyReachableYard(actor(ORG_B, whole)), { id: other.id, name: "Pátio B1" });
});

test("me: onlyYard sai como foi lido, e não sai quando a leitura falha", async () => {
  assert.deepEqual(meOnlyYardField(await resolveOnlyYardActor(async () => ({ id: "y1", name: "Pátio A1" }), ORG_A, "u")), { onlyYard: { id: "y1", name: "Pátio A1" } });
  assert.deepEqual(meOnlyYardField(await resolveOnlyYardActor(async () => null, ORG_A, "u")), { onlyYard: null });
  assert.deepEqual(meOnlyYardField(await resolveOnlyYardActor(async () => { throw new Error("offline"); }, ORG_A, "u")), {});
  assert.deepEqual(meOnlyYardField(await resolveOnlyYardActor(undefined, ORG_A, "u")), {});
});

test("GET /me (app montado): cada organização recebe o próprio pátio único, e nunca o da outra", async () => {
  const { createApp } = await import("../src/app.js");
  const { CoreSaasRegistry } = await import("../src/modules/core-saas/services/core-saas.service.js");
  const { MemoryCoreSaasAdapter } = await import("../src/modules/core-saas/services/memory-core-saas.adapter.js");
  const { InMemoryCoreSaasStore } = await import("../src/modules/core-saas/store/core-saas.store.js");
  const { getMemoryYardRepositoryForTests, resetYardRuntimeForTests } = await import("../src/modules/yard/yard.service.js");

  resetYardRuntimeForTests();
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const organizations = ["Alfa", "Beta"].map((label) => {
    const tenant = registry.createTenant({ name: `Organização ${label}` });
    const admin = registry.createUser({ tenantId: tenant.id, name: "Admin Exemplo", email: `admin-${label}@example.invalid`, roles: ["tenant_admin"] });
    return { label, tenant, admin };
  });
  for (const { label, tenant } of organizations) {
    await getMemoryYardRepositoryForTests().createYard({ tenantId: tenant.id, branchId: BRANCH, name: `Pátio ${label}`, address: "Rua Um, 1", timezone: "America/Sao_Paulo", active: true } as never);
  }

  const server = createApp(new MemoryCoreSaasAdapter(registry)).listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    for (const { label, tenant, admin } of organizations) {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/me`, { headers: { "x-user-id": admin.id, "x-tenant-id": tenant.id, "x-role": "tenant_admin" } });
      assert.equal(response.status, 200);
      const { data } = (await response.json()) as { data: { tenant: { id: string }; onlyYard?: { id: string; name: string } | null } };
      assert.equal(data.tenant.id, tenant.id);
      assert.equal(data.onlyYard?.name, `Pátio ${label}`);
      assert.ok(data.onlyYard.id);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetYardRuntimeForTests();
  }
});
