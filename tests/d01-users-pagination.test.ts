import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { grantOrganizationScope } from "./helpers/organization-scope.js";
import { createApp } from "../src/app.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { InMemoryNotificationRepository } from "../src/modules/notifications/notification.repository.js";
import { NotificationService } from "../src/modules/notifications/notification.service.js";
import { NotificationController } from "../src/modules/notifications/notification.controller.js";
import { PrismaNotificationRepository } from "../src/modules/notifications/notification-prisma.repository.js";
import { PrismaGeographicCodeRepository } from "../src/modules/registry/geographic-codes/geographic-code-prisma.repository.js";
import { InMemoryGeographicCodeRepository } from "../src/modules/registry/geographic-codes/geographic-code.repository.js";
import { getMemoryCommissionRepositoryForTests, resetCommissionRuntimeForTests } from "../src/modules/commissions/commission.service.js";

test("catálogo geográfico em memória: páginas desempata versões fora da ordem de inserção", async () => {
  const repository = new InMemoryGeographicCodeRepository();
  for (const version of ["2026", "2025"]) await repository.create({
    tenantId: "synthetic-org", rlsTenantId: "synthetic-org", kind: "MUNICIPIO", code: "3550308", name: "Cidade exemplo", version,
  });
  const first = await repository.list({ tenantId: "synthetic-org", limit: 1, offset: 0 });
  const second = await repository.list({ tenantId: "synthetic-org", limit: 1, offset: 1 });
  assert.deepEqual([first.items[0]?.version, second.items[0]?.version], ["2025", "2026"]);
  assert.notEqual(first.items[0]?.id, second.items[0]?.id);
});

test("notificações: offset alcança a página seguinte sem mudar os filtros", async () => {
  const repository = new InMemoryNotificationRepository();
  const service = new NotificationService(repository);
  const actor = { tenantId: "synthetic-org", userId: "synthetic-user", roles: ["tenant_admin"], permissions: ["notifications:read"] } as const;
  for (let i = 0; i < 131; i++) await repository.create({
    tenantId: actor.tenantId, recipientUserId: actor.userId, type: "checklist_run.completed",
    title: "Exemplo", message: "Exemplo", severity: "success", metadata: {},
  });
  const first = await service.listMyNotifications(actor, { limit: 100 });
  const second = await service.listMyNotifications(actor, { limit: 100, offset: 100 } as Parameters<typeof service.listMyNotifications>[1]);
  assert.deepEqual([first.length, second.length], [100, 31]);
  assert.equal(new Set([...first, ...second].map((item) => item.id)).size, 131);
  const controller = new NotificationController(async () => service);
  const result = await controller.listMyNotifications({ tenantContext: actor, query: { limit: "100", offset: "100" } } as never);
  assert.equal(result.data.length, 31);
  for (const offset of ["-1", "1.5", "abc"]) {
    await assert.rejects(controller.listMyNotifications({ tenantContext: actor, query: { offset } } as never), { statusCode: 400 });
  }
});

test("notificações Prisma: aplica offset e desempate na consulta existente", async () => {
  let query: any;
  const repository = new PrismaNotificationRepository({ notification: {
    findMany: async (args: unknown) => { query = args; return []; },
  } } as never);
  await repository.listByRecipient({ tenantId: "synthetic-org", recipientUserId: "synthetic-user", hiddenSourceTypes: [], filters: { limit: 100, offset: 100 } as never });
  assert.equal(query.skip, 100);
  assert.equal(query.take, 100);
  assert.deepEqual(query.orderBy, [{ created_at: "desc" }, { id: "asc" }]);
});

test("catálogo geográfico: ordenação total desempata versões e identidades", async () => {
  let query: unknown;
  const repository = new PrismaGeographicCodeRepository({ geographicCode: {
    findMany: async (args: unknown) => { query = args; return []; },
    count: async () => 0,
  } } as never);
  await repository.list({ tenantId: "synthetic-org", limit: 20, offset: 20 });
  assert.deepEqual((query as { orderBy: unknown }).orderBy, [{ name: "asc" }, { code: "asc" }, { version: "asc" }, { id: "asc" }]);
});

test("/users respeita páginas disjuntas, total visível e valida os limites", async () => {
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = registry.createTenant({ name: "Organização sintética" });
  const admin = registry.createUser({ tenantId: tenant.id, name: "Admin", email: "admin@example.invalid", roles: ["tenant_admin"] });
  await grantOrganizationScope(tenant.id, admin.id);
  for (let i = 0; i < 24; i++) registry.createUser({ tenantId: tenant.id, name: "Mesmo nome", email: `u${i}@example.invalid`, roles: ["viewer"] });
  const server = createApp(new MemoryCoreSaasAdapter(registry)).listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/users`;
    const headers = { "x-user-id": admin.id, "x-tenant-id": tenant.id, "x-role": "tenant_admin" };
    const read = async (query: string) => {
      const response = await fetch(`${base}${query}`, { headers });
      assert.equal(response.status, 200);
      return response.json() as Promise<{ data: { id: string }[]; pagination: { total: number; offset: number; limit: number } }>;
    };
    const a = await read("?limit=10&offset=0");
    const b = await read("?limit=10&offset=10");
    const c = await read("?limit=10&offset=20");
    assert.equal(a.data.length, 10, "limit=10 deve devolver dez usuários, não a lista inteira");
    assert.deepEqual([a.data.length, b.data.length, c.data.length], [10, 10, 5]);
    assert.equal(new Set([...a.data, ...b.data, ...c.data].map((u) => u.id)).size, 25);
    assert.deepEqual(b.pagination, { total: 25, limit: 10, offset: 10 });
    assert.deepEqual((await read("?limit=10&offset=10")).data, b.data);
    for (const query of ["?limit=101", "?limit=0", "?offset=-1", "?offset=1.5", "?limit=abc"]) {
      assert.equal((await fetch(`${base}${query}`, { headers })).status, 400, query);
    }
    // Confirma o contrato monetário no servidor HTTP real, sem alterar o motor ou qualquer valor.
    resetCommissionRuntimeForTests();
    const commissions = getMemoryCommissionRepositoryForTests();
    for (let i = 0; i < 131; i++) commissions.seedCalculationForTests({ tenantId: tenant.id, payeeId: admin.id, amount: 125 });
    const amounts: number[] = [];
    for (const offset of [0, 100]) {
      const response = await fetch(`${base.replace(/\/users$/, "/commissions/calculations")}?limit=100&offset=${offset}&payee_id=${admin.id}`, { headers });
      assert.equal(response.status, 200);
      const body = await response.json() as { items: { amount: number }[]; pagination: { total: number } };
      assert.equal(body.pagination.total, 131);
      assert.equal(body.items.length, offset === 0 ? 100 : 31);
      amounts.push(...body.items.map((row) => row.amount));
    }
    assert.equal(amounts.reduce((total, amount) => total + amount, 0), 16375);
  } finally {
    resetCommissionRuntimeForTests();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
