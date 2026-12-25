import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { PrismaClient } from "@prisma/client";
import { withTenantRls } from "../src/database/rls.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M12-08 — drill das migrações aditivas do cadastro de classificações financeiras:
//   20261202000000_add_financial_classifications            → tabelas cost_centers/financial_categories
//                                                            + RLS FORCE + FK no financial_titles;
//   20261202010000_grant_financial_classifications_permissions → read/create/update para
//                                                            manager e finance.
// Padrão: tests/leg-vehicle-types-migration-drill-db.test.ts.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TABLE_MIGRATION = "20261202000000_add_financial_classifications";
const GRANT_MIGRATION = "20261202010000_grant_financial_classifications_permissions";
const KEYS = [
  "cost_centers:read",
  "cost_centers:create",
  "cost_centers:update",
  "financial_categories:read",
  "financial_categories:create",
  "financial_categories:update",
] as const;
const READ_ROLES = ["super_admin", "tenant_admin", "manager", "finance"] as const;
const WRITE_ROLES = ["super_admin", "tenant_admin", "manager", "finance"] as const;

let prismaPromise: Promise<PrismaClient> | undefined;

function getPrisma(): Promise<PrismaClient> {
  return (prismaPromise ??= import("../src/database/prisma.js").then((module) => module.prisma as PrismaClient));
}

function grantBodyStatements(): string[] {
  return readFileSync(path.join(ROOT, "prisma", "migrations", GRANT_MIGRATION, "migration.sql"), "utf8")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((s) => s.replace(/;\s*$/, "").trim())
    .filter((s) => s && !/^(BEGIN|COMMIT)$/i.test(s));
}

if (!connectionString) {
  test("B-LEG-M12-08 · drill exige DATABASE_URL", {
    skip: "Defina DATABASE_URL para executar o drill das migrações de classificações financeiras.",
  });
} else {
  test(`${TABLE_MIGRATION}: tabelas, RLS FORCE, políticas por escopo e colunas/FK em financial_titles`, async () => {
    const db = await getPrisma();
    const catalog = (await db.$queryRawUnsafe(`
      SELECT
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname IN ('cost_centers','financial_categories')) AS tables,
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname IN ('cost_centers','financial_categories')
            AND c.relrowsecurity AND c.relforcerowsecurity) AS forced,
        (SELECT count(*)::int FROM pg_policies
          WHERE tablename IN ('cost_centers','financial_categories')
            AND qual LIKE '%app.current_tenant_id%') AS tenant_policies,
        (SELECT count(*)::int FROM pg_policies
          WHERE tablename = 'financial_categories' AND qual LIKE '%tenant_id IS NULL%') AS global_policy,
        (SELECT count(*)::int FROM information_schema.columns
          WHERE table_name = 'financial_titles' AND column_name IN ('cost_center_id','financial_category_id')) AS title_columns,
        (SELECT count(*)::int FROM information_schema.table_constraints
          WHERE constraint_name IN
            ('financial_titles_tenant_id_cost_center_id_fkey','financial_titles_financial_category_id_fkey')) AS title_fks
    `)) as Array<{ tables: number; forced: number; tenant_policies: number; global_policy: number; title_columns: number; title_fks: number }>;
    assert.deepEqual(catalog, [{ tables: 2, forced: 2, tenant_policies: 2, global_policy: 1, title_columns: 2, title_fks: 2 }]);
  });

  test(`${TABLE_MIGRATION}: categoria global (tenant_id NULL) visível a qualquer organização sob RLS; a de outro tenant não`, async () => {
    const db = await getPrisma();
    const slugA = `leg-m1208-a-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const slugB = `leg-m1208-b-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const [tenantA, tenantB] = (
      await db.$queryRawUnsafe(
        `INSERT INTO tenants (name, slug) VALUES ($1, $1), ($2, $2) RETURNING id`,
        slugA,
        slugB,
      )
    ) as Array<{ id: string }>;

    await db.$executeRawUnsafe(
      `INSERT INTO financial_categories (tenant_id, kind, name) VALUES (NULL, 'ORIGEM', 'Origem global comum')`,
    );
    await db.$executeRawUnsafe(
      `INSERT INTO financial_categories (tenant_id, kind, name) VALUES ($1::uuid, 'ORIGEM', 'Origem do A')`,
      tenantA!.id,
    );

    const role = await createEphemeralRole(db, connectionString!);
    try {
      const posture = (await role.client.$queryRawUnsafe(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

      const semGucTenant = (await role.client.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM financial_categories WHERE tenant_id IS NOT NULL`,
      )) as Array<{ n: number }>;
      assert.equal(semGucTenant[0]!.n, 0, "sem GUC, as linhas tenant-scoped ficam invisíveis");

      const semGucGlobal = (await role.client.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM financial_categories WHERE tenant_id IS NULL`,
      )) as Array<{ n: number }>;
      assert.equal(semGucGlobal[0]!.n, 1, "o catálogo global continua visível sem GUC (empresa 1 comum)");

      const visibleA = await withTenantRls(role.client, tenantA!.id, (tx) =>
        tx.$queryRawUnsafe<Array<{ name: string }>>(
          `SELECT name FROM financial_categories WHERE kind = 'ORIGEM' AND is_active ORDER BY name`,
        ),
      );
      const namesA = visibleA.map((row) => row.name);
      assert.ok(namesA.includes("Origem global comum"));
      assert.ok(namesA.includes("Origem do A"));

      const visibleB = await withTenantRls(role.client, tenantB!.id, (tx) =>
        tx.$queryRawUnsafe<Array<{ name: string }>>(
          `SELECT name FROM financial_categories WHERE kind = 'ORIGEM' AND is_active ORDER BY name`,
        ),
      );
      const namesB = visibleB.map((row) => row.name);
      assert.ok(namesB.includes("Origem global comum"));
      assert.ok(!namesB.includes("Origem do A"));
    } finally {
      await role.drop();
    }
  });

  test(`${GRANT_MIGRATION}: corpo idempotente e permissões concedidas a manager e finance`, async () => {
    const db = await getPrisma();
    const statements = grantBodyStatements();
    assert.ok(statements.length >= 3, `corpo da migração lido: ${statements.length} sentença(s)`);

    // Os papéis globais do grant não existem no job `backend` (só `prisma migrate deploy`, sem seed); a
    // re-aplicação do corpo (INSERT ... SELECT FROM roles) precisa deles. Mesma trava consultiva do
    // provisionamento; idempotente.
    for (const key of READ_ROLES) {
      await ensureSharedGlobalRole(db, { key });
    }

    await db.$transaction(statements.map((statement) => db.$executeRawUnsafe(statement)));
    await db.$transaction(statements.map((statement) => db.$executeRawUnsafe(statement)));

    const rows = (await db.$queryRawUnsafe(
      `SELECT r.key AS role, p.key AS permission
         FROM role_permissions rp
         JOIN roles r ON r.id = rp.role_id
         JOIN permissions p ON p.id = rp.permission_id
        WHERE p.key = ANY($1::text[])
        ORDER BY 1, 2`,
      [...KEYS],
    )) as Array<{ role: string; permission: string }>;

    const byRole: Record<string, string[]> = {};
    for (const row of rows) (byRole[row.role] ??= []).push(row.permission);

    for (const role of READ_ROLES) {
      assert.ok(byRole[role]?.includes("cost_centers:read"), `${role} tem cost_centers:read`);
      assert.ok(byRole[role]?.includes("financial_categories:read"), `${role} tem financial_categories:read`);
    }
    for (const role of WRITE_ROLES) {
      assert.ok(byRole[role]?.includes("cost_centers:create"), `${role} tem cost_centers:create`);
      assert.ok(byRole[role]?.includes("cost_centers:update"), `${role} tem cost_centers:update`);
      assert.ok(byRole[role]?.includes("financial_categories:create"), `${role} tem financial_categories:create`);
      assert.ok(byRole[role]?.includes("financial_categories:update"), `${role} tem financial_categories:update`);
    }
  });
}
