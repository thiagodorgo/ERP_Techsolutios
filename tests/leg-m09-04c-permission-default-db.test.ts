import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Prisma } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { ALL_ADMIN_ROLES, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { dropDisposableGlobalRoles, ensureSharedGlobalRole, withPlatformAdminFixtureLock } from "./helpers/shared-global-roles.js";

test("T-36'/T-37 · fila e recebimento nominais, tomada por concessão individual vigente", async (t) => {
  const adminUrl = process.env.DATABASE_URL;
  assert.ok(adminUrl, "backend-postgres requer DATABASE_URL");
  // O job geral migra o banco sem seed: o perfil global pode ter nascido noutra suíte, sem as concessões do catálogo.
  execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], {
    env: { ...process.env, DATABASE_URL: adminUrl }, stdio: "pipe", timeout: 180_000,
  });
  const prisma = createPrismaClient(adminUrl);
  const role = await createEphemeralRole(prisma, adminUrl, (runtimeUrl) => {
    process.env.DATABASE_URL = runtimeUrl;
    return createPrismaClient(runtimeUrl);
  });
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  const { env } = await import("../src/config/env.js");
  assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma");
  const { prisma: runtime } = await import("../src/database/prisma.js");
  const { createApp } = await import("../src/app.js");
  const { PrismaCoreSaasService } = await import("../src/modules/core-saas/services/prisma-core-saas.service.js");
  const app = createApp(new PrismaCoreSaasService());
  const { signAccessToken } = await import("../src/modules/auth/services/jwt.service.js");
  const { id: tenantId } = await prisma.tenant.create({
    data: { name: "Concessões de tomada", slug: `claim-admin-${randomUUID()}`, modules: ["patios"] },
  });
  const inTenant = <T>(operation: (tx: Prisma.TransactionClient) => Promise<T>) =>
    withTenantRls(prisma, tenantId, operation);
  const server = app.listen(0, "127.0.0.1");
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      await inTenant(async (tx) => {
        const where = { tenant_id: tenantId };
        await tx.userPermissionGrant.deleteMany({ where });
        await tx.authSession.deleteMany({ where });
        await tx.userRoleAssignment.deleteMany({ where });
        await tx.auditLog.deleteMany({ where });
        await tx.user.deleteMany({ where });
      });
      await prisma.tenant.delete({ where: { id: tenantId } });
    } finally {
      await runtime.$disconnect();
      try {
        await role.drop();
      } finally {
        process.env.DATABASE_URL = adminUrl;
        await prisma.$disconnect();
      }
    }
  });
  await new Promise<void>((resolve) => server.once("listening", resolve));

  const claim = await prisma.permission.findUniqueOrThrow({ where: { key: "work_orders:claim" } });
  const grants = await prisma.rolePermission.findMany({
    // O banco é compartilhado: perfis próprios de organizações de outras suítes não são padrão do catálogo.
    where: { permission_id: claim.id, role: { OR: [{ tenant_id: null }, { tenant_id: tenantId }] } },
    select: { role: { select: { key: true, tenant_id: true } } },
  });
  assert.deepEqual(grants, [{ role: { key: "field_technician", tenant_id: null } }]);

  const suffix = randomUUID();
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/authority-removals`;
  const call = randomUUID();

  async function checkAdmin(key: Role, roleId: string) {
    const email = `${key}-${suffix}@example.test`;
    const user = await inTenant(async (tx) => {
      const created = await tx.user.create({ data: { tenant_id: tenantId, email, name: key } });
      await tx.userRoleAssignment.create({
        data: { tenant_id: tenantId, user_id: created.id, role_id: roleId },
      });
      const session = await tx.authSession.create({
        data: {
          tenant_id: tenantId, user_id: created.id, refresh_token_hash: randomUUID(),
          expires_at: new Date(Date.now() + 3_600_000),
        },
      });
      return { ...created, sessionId: session.id };
    });
    const token = await signAccessToken({
      tenant_id: tenantId, user_id: user.id, email, roles: [key], session_id: user.sessionId,
    });
    const request = async (path: string, method: "GET" | "POST") => {
      const response = await fetch(base + path, { method, headers: { authorization: `Bearer ${token}` } });
      return { status: response.status, body: await response.json() };
    };
    const checkDenied = async () => {
      for (const result of [await request("/claims", "GET"), await request(`/${call}/claim`, "POST")]) {
        assert.equal(result.status, 403, JSON.stringify(result.body));
        assert.equal(result.body.error.reason, "permission_required");
      }
    };
    await checkDenied();
    const queueBefore = await request("", "GET");
    const receiveBefore = await request(`/${call}/receive`, "POST");
    if (key === "tenant_admin") {
      assert.equal(queueBefore.status, 200, JSON.stringify(queueBefore.body));
      assert.deepEqual(queueBefore.body.data, []);
      assert.equal(receiveBefore.status, 404, JSON.stringify(receiveBefore.body));
      assert.equal(receiveBefore.body.error.reason, "authority_removal_not_found");
    } else {
      for (const result of [queueBefore, receiveBefore]) {
        assert.equal(result.status, 403, JSON.stringify(result.body));
        assert.equal(result.body.error.reason, "permission_required");
      }
    }

    const individual = await inTenant((tx) => tx.userPermissionGrant.create({
      data: {
        tenant_id: tenantId, user_id: user.id, permission_id: claim.id, effect: "allow",
        reason: "Concessão individual do ensaio", starts_at: new Date(Date.now() - 60_000),
        expires_at: new Date(Date.now() + 60_000), created_by: user.id, updated_by: user.id,
      },
    }));
    const page = await request("/claims", "GET");
    assert.equal(page.status, 200, JSON.stringify(page.body));
    assert.equal(page.body.pagination.total, 0);
    const take = await request(`/${call}/claim`, "POST");
    assert.equal(take.status, 403, JSON.stringify(take.body));
    assert.equal(take.body.error.reason, "driver_not_found");
    assert.deepEqual(await request(`/${call}/receive`, "POST"), receiveBefore);

    await inTenant((tx) => tx.userPermissionGrant.update({
      where: { id: individual.id }, data: { revoked_at: new Date() },
    }));
    await checkDenied();
    await inTenant(async (tx) => {
      const where = { tenant_id: tenantId };
      assert.equal(await tx.authorityRemovalRequest.count({ where }), 0);
      assert.equal(await tx.workOrder.count({ where }), 0);
      assert.equal(await tx.fieldDispatch.count({ where }), 0);
    });
  }

  for (const key of ALL_ADMIN_ROLES) {
    await t.test(key, async () => {
      if (key !== "platform_admin") {
        const { id } = await prisma.role.findFirstOrThrow({ where: { tenant_id: null, key } });
        await checkAdmin(key, id);
        return;
      }

      await withPlatformAdminFixtureLock(prisma, async () => {
        const platform = await ensureSharedGlobalRole(prisma, { key, scope: "platform" });
        try {
          await checkAdmin(key, platform.id);
        } finally {
          await inTenant((tx) => tx.userRoleAssignment.deleteMany({
            where: { tenant_id: tenantId, role_id: platform.id },
          }));
          if (platform.created) await dropDisposableGlobalRoles(prisma, [platform.id]);
        }
      });
    });
  }
});
