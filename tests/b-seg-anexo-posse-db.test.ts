import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test from "node:test";
import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";
import { ensurePermission } from "./helpers/db-permissions.js";

// O trabalho de banco roda no backend-postgres; os dados são exclusivos deste teste.
test("T-ANX-DB-01 papel sem bypass: custódia e ofício de outro pátio ou organização tem o corpo do ausente no download e DELETE", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é necessário");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const admin = createPrismaClient(process.env.ADMIN_DATABASE_URL ?? process.env.DATABASE_URL);
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  const tenants: Array<{ id: string; roleId: string }> = [];
  try {
    role = await createEphemeralRole(admin, process.env.ADMIN_DATABASE_URL ?? process.env.DATABASE_URL);
    const posture = await role.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, { signAccessToken }, { RlsPrismaAttachmentRepository }] = await Promise.all([
      import("../src/app.js"), import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"), import("../src/modules/auth/index.js"),
      import("../src/modules/attachments/attachment-prisma.repository.js"),
    ]);
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(role.client), role.client)).listen(0, "127.0.0.1");
    const base = await getBaseUrl(server);
    const one = async (sql: string, ...values: unknown[]) => (await admin.$queryRawUnsafe<Array<{ id: string }>>(`${sql} RETURNING id::text`, ...values))[0]!.id;
    const seed = async () => {
      const suffix = randomUUID();
      const tenant = await one("INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ARRAY['patios']::text[])", `anexo-${suffix}`);
      const roleId = await one("INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, 'tenant_admin', 'Admin', 'tenant')", tenant);
      tenants.push({ id: tenant, roleId });
      const branch = await one("INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', $2)", tenant, suffix);
      const yard = async (name: string) => one("INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, $3, 'Rua')", tenant, branch, name);
      const yardA = await yard("A"), yardB = await yard("B");
      const profile = await one("INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Convênio', 'PUBLIC_AGREEMENT')", tenant);
      const processId = await one("INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at) VALUES ($1::uuid, $2::uuid, $3::uuid, 'Autoridade', true, 'Teste', 'IN_CUSTODY', now())", tenant, profile, yardB);
      const processInScope = await one("INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at) VALUES ($1::uuid, $2::uuid, $3::uuid, 'Autoridade', true, 'Teste', 'IN_CUSTODY', now())", tenant, profile, yardA);
      const user = await admin.user.create({ data: { tenant_id: tenant, name: "Ator", email: `${suffix}@example.invalid` } });
      await admin.userRoleAssignment.create({ data: { tenant_id: tenant, user_id: user.id, role_id: roleId } });
      await admin.userAccessScope.create({ data: { tenant_id: tenant, user_id: user.id, scope_type: "YARD", yard_id: yardA, created_by: user.id, updated_by: user.id } });
      const repository = new RlsPrismaAttachmentRepository(admin);
      const attachment = await repository.createAttachment({ tenantId: tenant, entityType: "custody_document", entityId: processId, fileUrl: "internal://fixture", status: "pending_review", metadata: {} });
      assert.ok(attachment);
      const reachable = await repository.createAttachment({ tenantId: tenant, entityType: "custody_document", entityId: processInScope, fileUrl: "internal://fixture", status: "pending_review", metadata: {} });
      assert.ok(reachable);
      const token = await signAccessToken({ user_id: user.id, tenant_id: tenant, email: user.email, roles: ["tenant_admin"] });
      const letterFile = async (process: string) => {
        const letter = await one("INSERT INTO impound_received_documents (tenant_id, process_id, received_on, description) VALUES ($1::uuid, $2::uuid, '2026-11-02', 'Oficio')", tenant, process);
        const file = await repository.createAttachment({ tenantId: tenant, entityType: "impound_received_document", entityId: letter, fileUrl: "internal://fixture", status: "pending_review", metadata: {} });
        assert.ok(file);
        return file.id;
      };
      const outsideLetter = await letterFile(processId), reachableLetter = await letterFile(processInScope);
      return { tenant, user: user.id, attachment: attachment.id, reachable: reachable.id, outsideLetter, reachableLetter, token };
    };
    const a = await seed(), b = await seed();
    const permissions = await Promise.all(["impound:read", "impound:update", "impound:notify", "legacy_archive:read_people"].map((key) => ensurePermission(admin, key)));
    const grant = async (effect: "allow" | "deny") => {
      for (const permission of permissions) await admin.$executeRawUnsafe("INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, starts_at, expires_at, reason, created_by, updated_by) VALUES ($1::uuid, $2::uuid, $3::uuid, $4, now() - interval '1 hour', now() + interval '1 day', 'Teste', $2::uuid, $2::uuid)", a.tenant, a.user, permission.id, effect);
    };
    const call = async (method: string, id: string) => {
      const response = await fetch(`${base}/api/v1/attachments/${id}${method === "GET" ? "/download" : ""}`, { method, headers: { authorization: `Bearer ${a.token}` } });
      return { status: response.status, body: await response.json() };
    };
    await grant("allow");
    assert.equal((await call("GET", a.reachable)).status, 409);
    assert.equal((await call("GET", a.reachableLetter)).status, 409, "o ofício do pátio do ator segue alcançável");
    for (const method of ["GET", "DELETE"]) {
      const absent = await call(method, randomUUID());
      assert.equal(absent.status, 404);
      assert.deepEqual(await call(method, a.attachment), absent);
      assert.deepEqual(await call(method, a.outsideLetter), absent);
      assert.deepEqual(await call(method, b.attachment), absent);
    }
    await grant("deny");
    assert.equal((await call("GET", a.reachable)).status, 403);
    for (const method of ["GET", "DELETE"]) {
      const absent = await call(method, randomUUID());
      assert.equal(absent.status, 404);
      assert.deepEqual(await call(method, a.attachment), absent);
      assert.deepEqual(await call(method, a.outsideLetter), absent);
      assert.deepEqual(await call(method, b.attachment), absent);
    }
    const remaining = await admin.attachment.count({ where: { id: { in: [a.attachment, a.outsideLetter, b.attachment] }, deleted_at: null } });
    assert.equal(remaining, 3);
  } finally {
    if (server) await closeServer(server);
    for (const tenant of tenants) await admin.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      await sweepTenant(tx, tenant.id, [tenant.roleId]);
    }, { timeout: 60_000 });
    delete (globalThis as { prisma?: unknown }).prisma;
    await role?.drop();
    await admin.$disconnect();
  }
});
