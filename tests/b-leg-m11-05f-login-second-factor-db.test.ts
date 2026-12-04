import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { Prisma } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { AuthSessionService } from "../src/modules/auth/services/auth-session.service.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M11-05F banco real exige DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  const db = createPrismaClient(connectionString);
  after(async () => db.$disconnect());

  test("T-D3 tabela do passe tem RLS habilitada e forçada", async () => {
    const [row] = await db.$queryRaw<Array<{ enabled: boolean; forced: boolean }>>`
      SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced
      FROM pg_class WHERE oid = 'mfa_login_challenges'::regclass
    `;
    assert.deepEqual(row, { enabled: true, forced: true });
    const policies = await db.$queryRaw<Array<{ name: string }>>`
      SELECT polname AS name FROM pg_policy WHERE polrelid = 'mfa_login_challenges'::regclass
    `;
    assert.deepEqual(policies.map((value) => value.name), ["mfa_login_challenges_tenant_isolation"]);
  });

  test("T-D2 colunas da sessão e do bloqueio existem com os tipos contratados", async () => {
    const columns = await db.$queryRaw<Array<{ table_name: string; column_name: string; data_type: string }>>`
      SELECT table_name, column_name, data_type
      FROM information_schema.columns
      WHERE table_schema = 'public' AND (
        (table_name = 'auth_sessions' AND column_name IN ('second_factor_at', 'second_factor_method')) OR
        (table_name = 'mfa_enrollments' AND column_name IN ('failed_attempts', 'locked_until'))
      ) ORDER BY table_name, column_name
    `;
    assert.equal(columns.length, 4);
    assert.deepEqual(columns.map((value) => `${value.table_name}.${value.column_name}`), [
      "auth_sessions.second_factor_at",
      "auth_sessions.second_factor_method",
      "mfa_enrollments.failed_attempts",
      "mfa_enrollments.locked_until",
    ]);
  });

  test("T-S1 e T-D6 refresh revoga sessão sem marca e conserva sessão marcada", async () => {
    const tenantId = randomUUID();
    const userId = randomUUID();
    const roleId = randomUUID();
    await db.tenant.create({ data: { id: tenantId, name: `MFA ${tenantId}`, slug: `mfa-${tenantId}` } });
    await db.user.create({ data: { id: userId, tenant_id: tenantId, name: "Usuário MFA", email: `mfa-${userId}@example.test` } });
    await db.role.create({ data: { id: roleId, tenant_id: tenantId, key: "operator", name: "Operador", scope: "tenant" } });
    await db.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: userId, role_id: roleId } });
    const runWithTenantContext = async <T>(
      scopedTenantId: string,
      work: (tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> => withTenantRls(db, scopedTenantId, work);
    const sessions = new AuthSessionService(
      runWithTenantContext,
      undefined,
      { resolveSecondFactorRequirement: async () => "verify" },
    );
    try {
      const unmarked = await sessions.createSession({ tenant_id: tenantId, user_id: userId });
      const unmarkedRow = await db.authSession.findUniqueOrThrow({ where: { id: unmarked.sessionId } });
      assert.equal(unmarkedRow.second_factor_at, null);
      assert.equal(unmarkedRow.second_factor_method, null);
      const refused = await sessions.refreshSession(unmarked.refreshToken);
      assert.deepEqual(refused, { ok: false, reason: "second_factor_required" });
      const revoked = await db.authSession.findUniqueOrThrow({ where: { id: unmarked.sessionId } });
      assert.ok(revoked.revoked_at instanceof Date);

      const marked = await sessions.createSession({ tenant_id: tenantId, user_id: userId, second_factor_method: "totp" });
      const markedRow = await db.authSession.findUniqueOrThrow({ where: { id: marked.sessionId } });
      assert.ok(markedRow.second_factor_at instanceof Date);
      assert.equal(markedRow.second_factor_method, "totp");
      const renewed = await sessions.refreshSession(marked.refreshToken);
      assert.equal(renewed.ok, true);
    } finally {
      await db.authSession.deleteMany({ where: { tenant_id: tenantId } });
      await db.auditLog.deleteMany({ where: { tenant_id: tenantId } });
      await db.userRoleAssignment.deleteMany({ where: { tenant_id: tenantId } });
      await db.role.deleteMany({ where: { tenant_id: tenantId } });
      await db.user.deleteMany({ where: { tenant_id: tenantId } });
      await db.tenant.delete({ where: { id: tenantId } });
    }
  });
}
