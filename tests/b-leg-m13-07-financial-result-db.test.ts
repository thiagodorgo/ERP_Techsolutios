import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { createCensusPrismaClient } from "./helpers/census-db.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";

test("T-A01-db sessão real respeita negação individual das duas permissões do Resultado", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL da janela de testes é obrigatória");
  const client = createCensusPrismaClient(process.env.DATABASE_URL);
  const suffix = randomUUID();
  const tenant = await client.tenant.create({ data: { name: "Financial result test", slug: `result-${suffix}`, modules: ["finance"] } });
  (globalThis as { prisma?: PrismaClient }).prisma = client;
  try {
    const [{ createApp }, { PrismaCoreSaasService }, { signAccessToken }, { getBaseUrl, closeServer }] = await Promise.all([
      import("../src/app.js"), import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/auth/services/jwt.service.js"), import("./helpers/auth-identity-fixture.js"),
    ]);
    const role = await client.role.create({ data: { tenant_id: tenant.id, key: "finance", name: "Financeiro", scope: "tenant" } });
    const permissions = new Map<string, string>();
    for (const key of ["reports:read", "reports:money:read"]) {
      const permission = await client.permission.upsert({ where: { key }, create: { key, description: key }, update: {} });
      permissions.set(key, permission.id);
      await client.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
    }
    const server = createApp(new PrismaCoreSaasService(undefined, client)).listen(0, "127.0.0.1");
    try {
      const base = await getBaseUrl(server);
      for (const denied of [null, "reports:read", "reports:money:read"]) {
        const marker = randomUUID();
        const user = await client.user.create({ data: { tenant_id: tenant.id, name: "Report user", email: `${marker}@example.test` } });
        await client.userRoleAssignment.create({ data: { tenant_id: tenant.id, user_id: user.id, role_id: role.id } });
        if (denied) await client.userPermissionGrant.create({ data: { tenant_id: tenant.id, user_id: user.id, permission_id: permissions.get(denied)!, effect: "deny", reason: "Negação individual da fixture", created_by: user.id, updated_by: user.id } });
        const session = await client.authSession.create({ data: { tenant_id: tenant.id, user_id: user.id, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3_600_000) } });
        const token = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email: user.email, roles: ["finance"], session_id: session.id });
        const response = await fetch(`${base}/api/v1/reports/financial-result?competencia=2026-12`, { headers: { authorization: `Bearer ${token}` } });
        assert.equal(response.status, denied ? 403 : 503, denied ?? "fonte desligada");
        const body = await response.json();
        assert.equal(body.error.reason, denied ? "permission_required" : "financial_result_not_ready");
        assert.equal(body.data, undefined);
      }
    } finally { await closeServer(server); }
  } finally {
    await client.auditLog.deleteMany({ where: { tenant_id: tenant.id } });
    await client.authSession.deleteMany({ where: { tenant_id: tenant.id } });
    await client.userPermissionGrant.deleteMany({ where: { tenant_id: tenant.id } });
    await client.userRoleAssignment.deleteMany({ where: { tenant_id: tenant.id } });
    await client.rolePermission.deleteMany({ where: { role: { tenant_id: tenant.id } } });
    await client.role.deleteMany({ where: { tenant_id: tenant.id } });
    await client.user.deleteMany({ where: { tenant_id: tenant.id } });
    await client.tenant.delete({ where: { id: tenant.id } });
    await client.$disconnect();
  }
});
