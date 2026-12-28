import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Prisma } from "@prisma/client";
import { withTenantRls } from "../src/database/rls.js";
import { ALL_ADMIN_ROLES } from "../src/modules/core-saas/permissions/catalog.js";

test("T-37 · os administradores só recebem tomada por concessão individual vigente", async (t) => {
  assert.ok(process.env.DATABASE_URL, "backend-postgres requer DATABASE_URL");
  const { prisma } = await import("../src/database/prisma.js");
  const { app } = await import("../src/app.js");
  const { signAccessToken } = await import("../src/modules/auth/services/jwt.service.js");
  const claim = await prisma.permission.findUniqueOrThrow({ where: { key: "work_orders:claim" } });
  const grants = await prisma.rolePermission.findMany({
    where: { permission_id: claim.id },
    select: { role: { select: { key: true, tenant_id: true } } },
  });
  assert.deepEqual(grants, [{ role: { key: "field_technician", tenant_id: null } }]);

  const suffix = randomUUID();
  const { id: tenantId } = await prisma.tenant.create({
    data: { name: "Concessões de tomada", slug: `claim-admin-${suffix}`, modules: ["patios"] },
  });
  const inTenant = <T>(operation: (tx: Prisma.TransactionClient) => Promise<T>) =>
    withTenantRls(prisma, tenantId, operation);
  t.after(async () => {
    await inTenant(async (tx) => {
      const where = { tenant_id: tenantId };
      await tx.userPermissionGrant.deleteMany({ where });
      await tx.userRoleAssignment.deleteMany({ where });
      await tx.auditLog.deleteMany({ where });
      await tx.user.deleteMany({ where });
    });
    await prisma.tenant.delete({ where: { id: tenantId } });
  });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/authority-removals`;
  const call = randomUUID();

  for (const key of ALL_ADMIN_ROLES) {
    await t.test(key, async () => {
      const email = `${key}-${suffix}@example.test`;
      const user = await inTenant(async (tx) => {
        const role = await tx.role.findFirstOrThrow({ where: { tenant_id: null, key } });
        const created = await tx.user.create({ data: { tenant_id: tenantId, email, name: key } });
        await tx.userRoleAssignment.create({
          data: { tenant_id: tenantId, user_id: created.id, role_id: role.id },
        });
        return created;
      });
      const token = await signAccessToken({ tenant_id: tenantId, user_id: user.id, email, roles: [key] });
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
      const receiveBefore = await request(`/${call}/receive`, "POST");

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
    });
  }
});
