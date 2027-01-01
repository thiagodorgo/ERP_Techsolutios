import { addIndividualGrantWriterFixture } from "./helpers/individual-grant-writer-fixture.js";
import { jwtFixtureActor } from "./helpers/auth-identity-fixture.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("[CA-11] docs/rbac declara criação de OS pelo operator", () => {
  const document = readFileSync("docs/rbac.md", "utf8");
  const section = document.split("## work_orders\n")[1]?.split("\n## ")[0];
  assert.ok(section, "seção work_orders ausente");
  assert.match(section, /`operator`[^\n]*`work_orders:read`[^\n]*`work_orders:create`[^\n]*`work_orders:update`/);
});

test("[CA-02/03] origem e telefone do solicitante são validados e preservados", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const { randomUUID } = await import("node:crypto");
  const { createMemoryWorkOrderService, resetWorkOrderRuntimeForTests } = await import("../src/modules/work-orders/index.js");
  const { toWorkOrderDto } = await import("../src/modules/work-orders/work-order.dto.js");
  const service = createMemoryWorkOrderService();
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["work_orders:create"] } as never;
  try {
    const complete = { title: "Chamado", customerName: "Proprietário", service_details: { is_vehicle: true, plate: "ABC1234", vehicle: "Modelo", color: "Azul" } };
    const result = await service.create(actor, { ...complete, customerPhone: "111", requestSource: "whatsapp", requesterPhone: " +55 (11) 98765-4321 " });
    assert.equal(toWorkOrderDto(result).requesterPhone, "+55 (11) 98765-4321");
    assert.equal(toWorkOrderDto(result).requestSource, "whatsapp");
    assert.equal(result.customerPhone, "111");
    const events = await service.timeline(actor, result.id);
    assert.equal(JSON.stringify(events).includes("+55 (11) 98765-4321"), false);
    for (const source of ["presencial", "portal_autoridade"]) {
      const saved = await service.create(actor, { ...complete, requestSource: source });
      assert.equal(saved.requestSource, source);
      assert.equal(saved.requesterPhone, undefined);
    }
    await assert.rejects(() => service.create(actor, { ...complete, requestSource: "inválida" }));
    await assert.rejects(() => service.create(actor, { ...complete, requestSource: "telefone" }));
    await assert.rejects(() => service.create(actor, { ...complete, requestSource: "outro" }));
    for (const missing of ["customerName", "plate", "vehicle", "color"]) {
      const incomplete = { ...complete, customerName: missing === "customerName" ? "" : complete.customerName,
        service_details: { ...complete.service_details, [missing]: "" } };
      await assert.rejects(() => service.create(actor, { ...incomplete, requestSource: "presencial" }), missing);
    }
    const other = await service.create(actor, { ...complete, requestSource: "outro", requestSourceDescription: "Rádio" });
    assert.equal(toWorkOrderDto(other).requestSourceDescription, "Rádio");
  } finally { resetWorkOrderRuntimeForTests(); }
});

test("remoção exige dados completos mesmo sem origem; serviço sem veículo continua aceito", async () => {
  const { randomUUID } = await import("node:crypto");
  const { WorkOrderService } = await import("../src/modules/work-orders/work-order.service.js");
  const { InMemoryWorkOrderRepository } = await import("../src/modules/work-orders/work-order.repository.js");
  const removal = randomUUID();
  const residential = randomUUID();
  const custody = randomUUID();
  const service = new WorkOrderService(new InMemoryWorkOrderRepository(), {
    resolveServiceCatalog: async (_actor, id) => id === removal || id === residential || id === custody,
    resolveServiceCatalogTypeInfo: async (_actor, id) => ({ serviceType: id === removal ? "reboque" : "residencial", requiresDestination: false, opensCustody: id === custody }),
  });
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: [] } as never;
  const complete = { title: "Remoção", serviceCatalogId: removal, customerName: "Proprietário", service_details: { is_vehicle: true, plate: "ABC1234", vehicle: "Modelo", color: "Azul" } };
  for (const missing of ["customerName", "plate", "vehicle", "color"]) {
    const body = { ...complete, customerName: missing === "customerName" ? "" : complete.customerName,
      service_details: { ...complete.service_details, [missing]: "" } };
    await assert.rejects(() => service.create(actor, body), (error: { reason?: string }) => error.reason === (missing === "plate" ? "plate_required" : "incomplete_request"), missing);
  }
  const saved = await service.create(actor, complete);
  assert.equal(saved.requestSource, undefined);
  assert.equal(saved.requesterPhone, undefined);
  const other = await service.create(actor, { service_details: { is_vehicle: false }, title: "Serviço residencial", serviceCatalogId: residential });
  assert.ok(other.id);
  await assert.rejects(() => service.create(actor, { service_details: { is_vehicle: true, plate: "ABC1234" }, title: "Remoção", serviceCatalogId: custody }), (error: { reason?: string }) => error.reason === "incomplete_request");
});

test("[CA-07] liberação individual de chamado admite prazo ou concessão permanente", async () => {
  const { CoreSaasRegistry } = await import("../src/modules/core-saas/services/core-saas.service.js");
  const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
  const core = new CoreSaasRegistry();
  const tenant = core.createTenant({ name: "Organização" });
  const admin = core.createUser({ tenantId: tenant.id, name: "Admin", email: "admin@example.test", roles: ["tenant_admin"] });
  const subject = core.createUser({ tenantId: tenant.id, name: "Operador", email: "operador@example.test", roles: ["operator"] });
  const actor = { tenantId: tenant.id, userId: admin.id, roles: ["tenant_admin"], permissions: ROLE_PERMISSIONS.tenant_admin, explicitPermissions: false } as const;
  const input = { tenantId: tenant.id, userId: subject.id, permission: "work_orders:create", effect: "allow" as const, reason: "operação" };
  assert.equal(core.upsertUserPermissionGrant(input, actor).expiresAt, null);
  const expiresAt = new Date(Date.now() + 365 * 86400000);
  assert.equal(core.upsertUserPermissionGrant({ ...input, expiresAt }, actor).expiresAt?.getTime(), expiresAt.getTime());
  assert.throws(() => core.upsertUserPermissionGrant({ ...input, permission: "reports:billing" }, actor), /expiration/i);
});

test("[CA-07] adaptador Prisma grava validade nula e encerra sessões", async () => {
  const { PrismaCoreSaasService } = await import("../src/modules/core-saas/services/prisma-core-saas.service.js");
  const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
  const tenantId = "00000000-0000-4000-8000-000000000001";
  const actorUserId = "00000000-0000-4000-8000-000000000002";
  const subjectUserId = "00000000-0000-4000-8000-000000000003";
  const now = new Date();
  let expiration: unknown = "não gravado";
  let revoked = false;
  const row = { id: "00000000-0000-4000-8000-000000000004", tenant_id: tenantId, user_id: subjectUserId,
    permission_id: "00000000-0000-4000-8000-000000000005", effect: "allow", starts_at: now,
    expires_at: null, revoked_at: null, reason: "operação", created_by: actorUserId, updated_by: actorUserId,
    created_at: now, updated_at: now, permission: { key: "work_orders:create" } };
  const tx = {
    $queryRaw: async (sql: TemplateStringsArray) => sql[0]?.includes("economic_group_members") ? [] : [{ id: subjectUserId }], $executeRaw: async () => 1,
    permission: { findUnique: async () => ({ id: row.permission_id }) },
    user: { findFirst: async () => ({ id: subjectUserId, branch_id: null }) },
    userAccessScope: { findMany: async () => [] },
    userRoleAssignment: { count: async ({ where }: { where: { user_id: string } }) => where.user_id === actorUserId ? 1 : 0 },
    userPermissionGrant: { findUnique: async () => null, upsert: async ({ create }: { create: { expires_at: unknown } }) => { expiration = create.expires_at; return row; } },
    authSession: { updateMany: async () => { revoked = true; return { count: 1 }; } },
    auditLog: { create: async () => ({ id: "audit" }) },
  };
  addIndividualGrantWriterFixture(tx);
  const prisma = { $transaction: async <T>(work: (client: typeof tx) => Promise<T>) => work(tx) };
  const service = new PrismaCoreSaasService({} as ConstructorParameters<typeof PrismaCoreSaasService>[0], prisma as unknown as ConstructorParameters<typeof PrismaCoreSaasService>[1]);
  await service.upsertUserPermissionGrant({ tenantId, userId: subjectUserId, permission: "work_orders:create", effect: "allow", reason: "operação" },
    { tenantId, userId: actorUserId, authenticatedActor: jwtFixtureActor(tenantId, actorUserId), roles: ["tenant_admin"], permissions: ROLE_PERMISSIONS.tenant_admin, explicitPermissions: false });
  assert.equal(expiration, null);
  assert.equal(revoked, true);
});
