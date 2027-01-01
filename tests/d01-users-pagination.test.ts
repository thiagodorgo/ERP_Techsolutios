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
    assert.deepEqual([a.data.length, b.data.length, c.data.length], [10, 10, 5]);
    assert.equal(new Set([...a.data, ...b.data, ...c.data].map((u) => u.id)).size, 25);
    assert.deepEqual(b.pagination, { total: 25, limit: 10, offset: 10 });
    assert.deepEqual((await read("?limit=10&offset=10")).data, b.data);
    for (const query of ["?limit=101", "?limit=0", "?offset=-1", "?offset=1.5", "?limit=abc"]) {
      assert.equal((await fetch(`${base}${query}`, { headers })).status, 400, query);
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
