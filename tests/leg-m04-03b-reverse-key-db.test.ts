import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { FinancialEntryActorContext } from "../src/modules/financial-entries/financial-entry.types.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T6 exige DATABASE_URL e PostgreSQL migrado", { skip: "Defina DATABASE_URL para a prova persistente." });
} else {
  test("T6: a migração conserva perfis próprios e ajustes individuais vigentes", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const db = createPrismaClient(connectionString);
    try {
      const rows = await db.$queryRawUnsafe<Array<{ update_count: number; reverse_count: number }>>(`
        SELECT
          (SELECT count(*)::int FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE p.key='financial_entries:update') AS update_count,
          (SELECT count(*)::int FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE p.key='financial_entries:reverse') AS reverse_count`);
      assert.equal(rows[0]?.reverse_count, rows[0]?.update_count);
      const individual = await db.$queryRawUnsafe<Array<{ missing: number }>>(`
        SELECT count(*)::int AS missing FROM user_permission_grants old
        JOIN permissions op ON op.id=old.permission_id AND op.key='financial_entries:update'
        WHERE old.revoked_at IS NULL AND (old.expires_at IS NULL OR old.expires_at > now())
          AND NOT EXISTS (SELECT 1 FROM user_permission_grants fresh JOIN permissions np ON np.id=fresh.permission_id
            WHERE fresh.tenant_id=old.tenant_id AND fresh.user_id=old.user_id AND fresh.effect=old.effect
              AND np.key='financial_entries:reverse')`);
      assert.equal(individual[0]?.missing, 0);

      const persistedTenant = randomUUID();
      const persistedUser = randomUUID();
      const persistedRole = randomUUID();
      await db.$executeRawUnsafe(`
        INSERT INTO tenants (id,name,slug) VALUES ('${persistedTenant}','T6 persistente','t6-${persistedTenant}');
        INSERT INTO users (id,tenant_id,name,email) VALUES ('${persistedUser}','${persistedTenant}','T6','t6-${persistedTenant}@example.invalid');
        INSERT INTO roles (id,tenant_id,key,name,scope) VALUES ('${persistedRole}','${persistedTenant}','t6-${persistedRole}','T6','tenant');
        INSERT INTO user_role_assignments (tenant_id,user_id,role_id) VALUES ('${persistedTenant}','${persistedUser}','${persistedRole}');
        INSERT INTO role_permissions (role_id,permission_id)
          SELECT '${persistedRole}',id FROM permissions WHERE key IN ('financial_entries:update','financial_entries:reverse');
        INSERT INTO user_permission_grants (tenant_id,user_id,permission_id,effect,reason,created_by,updated_by)
          SELECT '${persistedTenant}','${persistedUser}',id,'deny','T6 negação vigente','${persistedUser}','${persistedUser}'
          FROM permissions WHERE key='financial_receivables:read';
      `);
      const { createPersistentAuthorizationResolver } = await import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js");
      const authorization = await createPersistentAuthorizationResolver(db)({ tenantId: persistedTenant, userId: persistedUser });
      assert.equal(authorization.permissions.includes("financial_entries:reverse"), true);
      assert.equal(authorization.deniedPermissions?.includes("financial_receivables:read"), true);

      const { createMemoryFinancialAccountService, resetFinancialAccountRuntimeForTests } = await import("../src/modules/financial-accounts/financial-account.service.js");
      const { createMemoryFinancialEntryService, resetFinancialEntryRuntimeForTests } = await import("../src/modules/financial-entries/financial-entry.service.js");
      const { createMemoryFinancialTitleService, resetFinancialTitleRuntimeForTests } = await import("../src/modules/financial-titles/financial-title.service.js");
      const tenantA = randomUUID();
      const owner: FinancialEntryActorContext = {
        tenantId: tenantA,
        userId: randomUUID(),
        roles: ["finance"],
        permissions: ["financial_entries:read", "financial_entries:create", "financial_entries:update", "financial_titles:read", "financial_titles:create"],
      };
      const outsider: FinancialEntryActorContext = { ...owner, tenantId: randomUUID(), userId: randomUUID(), deniedPermissions: ["financial_receivables:read"] };
      const titles = createMemoryFinancialTitleService();
      const accounts = createMemoryFinancialAccountService();
      const entries = createMemoryFinancialEntryService();
      const title = await titles.create(owner, { direction: "receivable", party_type: "customer", party_name: "T6", amount: 10, due_date: "2027-01-10", issue_date: "2027-01-01" });
      const account = await accounts.create(owner, { name: "T6" });
      const payment = await entries.payTitle(owner, title.id, { amount: 10, account_id: account.id, payment_method: "pix" });
      for (const operation of [
        () => entries.reverse(outsider, payment.id),
        () => entries.payTitle(outsider, title.id, { amount: 1, account_id: account.id, payment_method: "pix" }),
      ]) {
        await assert.rejects(operation, (error: unknown) => (error as { statusCode?: number }).statusCode === 404, "404 da organização precisa preceder o 403 de lado");
      }
      resetFinancialEntryRuntimeForTests();
      resetFinancialAccountRuntimeForTests();
      resetFinancialTitleRuntimeForTests();
    } finally {
      await db.$disconnect();
    }
  });
}
