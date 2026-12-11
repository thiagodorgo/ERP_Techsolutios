import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import type { FinancialEntryActorContext } from "../src/modules/financial-entries/financial-entry.types.js";

const connectionString = process.env.DATABASE_URL;
const migrationUrl = new URL(
  "../prisma/migrations/20261211100000_m04_03b_financial_entries_reverse/migration.sql",
  import.meta.url,
);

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
      const deniedUser = randomUUID();
      const allowedUser = randomUUID();
      const persistedRole = randomUUID();
      await db.$executeRawUnsafe(`
        INSERT INTO tenants (id,name,slug) VALUES ('${persistedTenant}','T6 persistente','t6-${persistedTenant}');
        INSERT INTO users (id,tenant_id,name,email) VALUES
          ('${deniedUser}','${persistedTenant}','T6 negado','t6-deny-${persistedTenant}@example.invalid'),
          ('${allowedUser}','${persistedTenant}','T6 permitido','t6-allow-${persistedTenant}@example.invalid');
        INSERT INTO roles (id,tenant_id,key,name,scope) VALUES ('${persistedRole}','${persistedTenant}','t6-${persistedRole}','T6','tenant');
        INSERT INTO user_role_assignments (tenant_id,user_id,role_id) VALUES ('${persistedTenant}','${deniedUser}','${persistedRole}');
        INSERT INTO role_permissions (role_id,permission_id)
          SELECT '${persistedRole}',id FROM permissions WHERE key='financial_entries:update';
        INSERT INTO user_permission_grants (tenant_id,user_id,permission_id,effect,reason,created_by,updated_by)
          SELECT '${persistedTenant}','${deniedUser}',id,'deny','T6 negação vigente','${deniedUser}','${deniedUser}'
          FROM permissions WHERE key='financial_entries:update'
          UNION ALL
          SELECT '${persistedTenant}','${allowedUser}',id,'allow','T6 concessão vigente','${allowedUser}','${allowedUser}'
          FROM permissions WHERE key='financial_entries:update';
      `);
      const migrationSql = await readFile(migrationUrl, "utf8");
      await db.$executeRawUnsafe(migrationSql);

      await db.$executeRawUnsafe(`
        DO $do$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='m0403b_t6_app') THEN
            CREATE ROLE m0403b_t6_app NOSUPERUSER NOBYPASSRLS;
          END IF;
        END $do$;
        GRANT USAGE ON SCHEMA public TO m0403b_t6_app;
        GRANT SELECT ON ALL TABLES IN SCHEMA public TO m0403b_t6_app;
      `);
      const applicationUrl = new URL(connectionString);
      applicationUrl.searchParams.set("options", "-c role=m0403b_t6_app");
      const applicationDb = createPrismaClient(applicationUrl.toString());
      const { createPersistentAuthorizationResolver } = await import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js");
      try {
        const roleAttributes = await applicationDb.$queryRawUnsafe<
          Array<{ current_user: string; rolsuper: boolean; rolbypassrls: boolean }>
        >(`SELECT current_user, r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname=current_user`);
        assert.deepEqual(roleAttributes, [{ current_user: "m0403b_t6_app", rolsuper: false, rolbypassrls: false }]);
        const resolveAuthorization = createPersistentAuthorizationResolver(applicationDb);
        const denied = await resolveAuthorization({ tenantId: persistedTenant, userId: deniedUser });
        assert.equal(denied.permissions.includes("financial_entries:reverse"), false);
        assert.equal(denied.deniedPermissions?.includes("financial_entries:reverse"), true);
        const allowed = await resolveAuthorization({ tenantId: persistedTenant, userId: allowedUser });
        assert.equal(allowed.permissions.includes("financial_entries:reverse"), true);
      } finally {
        await applicationDb.$disconnect();
      }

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
