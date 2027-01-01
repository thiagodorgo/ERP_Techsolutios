import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { PrismaClient } from "@prisma/client";
import { createOrgWithUser } from "./auth-identity-fixture.js";

// Somente banco descartável já migrado, na janela. Os pedidos testados usam JWT e RBAC persistente.
export async function createMapaDb() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL obrigatória na janela");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "local-test-mapa-only-not-a-secret";
  const { createPrismaClient } = await import("../../src/database/pg-connection.js");
  const db = createPrismaClient(url) as unknown as PrismaClient;
  (globalThis as { prisma?: unknown }).prisma = db;
  const suffix = randomUUID().slice(0, 8);
  const org = await createOrgWithUser(db, { name: "Mapa teste", slug: `mapa-${suffix}`, email: `mapa-${suffix}@example.invalid`, password: "Local-Test-M4pa-2027!", roleKey: "manager" });
  const { ROLE_PERMISSIONS } = await import("../../src/modules/core-saas/permissions/catalog.js");
  const grant = async (key: string) => {
    await db.$executeRaw`INSERT INTO permissions (key, description) VALUES (${key}, ${key}) ON CONFLICT (key) DO NOTHING`;
    await db.$executeRaw`INSERT INTO role_permissions (role_id, permission_id) SELECT ${org.roleId}::uuid, id FROM permissions WHERE key = ${key} ON CONFLICT DO NOTHING`;
  };
  for (const key of ROLE_PERMISSIONS.manager) await grant(key);
  await db.$executeRaw`UPDATE tenants SET modules = ARRAY['field_operations','vehicles','telemetry']::text[] WHERE id = ${org.tenantId}::uuid`;
  await db.$executeRaw`INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by)
    VALUES (${org.tenantId}::uuid,${org.userId}::uuid,'ORGANIZATION',${org.userId}::uuid,${org.userId}::uuid)`;
  const branch = await db.branch.create({ data: { tenant_id: org.tenantId, name: "Filial", code: `mapa-${suffix}` } });
  const yard = await db.yard.create({ data: { tenant_id: org.tenantId, branch_id: branch.id, name: "Pátio", address: "Local de teste" } });
  const user = async (name = "Técnico") => {
    const id = randomUUID();
    await db.$executeRaw`INSERT INTO users (id,tenant_id,name,email) VALUES (${id}::uuid,${org.tenantId}::uuid,${name},${`${id}@example.invalid`})`;
    // O técnico recebe papel próprio por organização; o catálogo global não é alterado.
    const techRole = await db.role.findFirst({ where: { tenant_id: org.tenantId, key: "field_technician" } })
      ?? await db.role.create({ data: { tenant_id: org.tenantId, key: "field_technician", name: "Técnico", scope: "tenant" } });
    for (const key of ROLE_PERMISSIONS.field_technician) {
      await db.$executeRaw`INSERT INTO permissions (key,description) VALUES (${key},${key}) ON CONFLICT (key) DO NOTHING`;
      await db.$executeRaw`INSERT INTO role_permissions (role_id,permission_id) SELECT ${techRole.id}::uuid,id FROM permissions WHERE key=${key} ON CONFLICT DO NOTHING`;
    }
    await db.userRoleAssignment.create({ data: { tenant_id: org.tenantId, user_id: id, role_id: techRole.id } });
    await db.$executeRaw`INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,yard_id,created_by,updated_by)
      VALUES (${org.tenantId}::uuid,${id}::uuid,'YARD',${yard.id}::uuid,${org.userId}::uuid,${org.userId}::uuid)`;
    return id;
  };
  const vehicle = async () => db.vehicle.create({ data: { tenant_id: org.tenantId, plate: `M${randomUUID().replaceAll("-", "").slice(0, 6).toUpperCase()}`, model: "Guincho", base_yard_id: yard.id } });
  let sequence = 0;
  const workOrder = async (vehicleId?: string) => db.workOrder.create({ data: { tenant_id: org.tenantId, code: `MAPA-${suffix}-${++sequence}`, title: "Atendimento", vehicle_id: vehicleId } });
  const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repos, { signAccessToken }] = await Promise.all([
    import("../../src/app.js"), import("../../src/modules/core-saas/services/prisma-core-saas.service.js"),
    import("../../src/modules/core-saas/store/prisma-core-saas.store.js"), import("../../src/modules/core-saas/repositories/index.js"), import("../../src/modules/auth/index.js"),
  ]);
  const core = new PrismaCoreSaasService(new PrismaCoreSaasStore(db, new repos.TenantRepository(db), new repos.UserRepository(db), new repos.RoleRepository(db), new repos.UserRoleRepository(db), new repos.AuditLogRepository(db)));
  const server = createApp(core).listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  const request = async (method: string, path: string, body?: unknown, actorId = org.userId, role = "manager") => {
    const token = await signAccessToken({ user_id: actorId, tenant_id: org.tenantId, email: actorId === org.userId ? org.email : `${actorId}@example.invalid`, roles: [role] as never });
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1${path}`, {
      method, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, json: await response.json(), cache: response.headers.get("cache-control") };
  };
  return { db, org, core, yard, grant, user, vehicle, workOrder, request,
    close: async () => { await new Promise<void>(resolve => server.close(() => resolve())); await db.$disconnect(); } };
}
