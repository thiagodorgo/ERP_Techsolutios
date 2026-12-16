import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const MIGRATION_URL = new URL(
  "../prisma/migrations/20261216160000_fleet_screen_permissions/migration.sql",
  import.meta.url,
);
const SCREEN_KEYS = [
  "screen:registry.vehicles",
  "screen:fleet.fuel",
  "screen:fleet.maintenance",
  "screen:fleet.fines",
  "screen:fleet.insurance",
  "screen:fleet.damages",
  "screen:fleet.statement",
  "screen:fleet.statementDetail",
] as const;
const REVOKED_ROLES = [
  "super_admin",
  "platform_admin",
  "tenant_admin",
  "legacy_consultation",
  "legacy_management_consultation",
  "legacy_yard_operator",
  "legacy_release_operator",
  "legacy_yard_supervisor",
  "legacy_unit_manager",
  "legacy_unit_authority_manager",
  "legacy_finance",
] as const;
const UNRELATED_KEY = "screen:test.frotaUnrelated";

function sqlBody(sql: string): string[] {
  return sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*(?:\n|$)/)
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0 && !/^(BEGIN|COMMIT)$/i.test(statement));
}

test("[CA-01][T-01] migration nomeia exatamente oito telas e onze papeis, sem revogacao ampla", async () => {
  const sql = (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");
  assert.match(sql, /^BEGIN;/);
  assert.match(sql, /ON CONFLICT \(key\) DO NOTHING/);
  assert.match(sql, /\nCOMMIT;\s*$/);

  const deleteSql = sql.slice(sql.indexOf("DELETE FROM role_permissions"));
  assert.doesNotMatch(deleteSql, /LIKE\s+'screen:%'/i);
  for (const key of SCREEN_KEYS) assert.match(deleteSql, new RegExp(`'${key.replaceAll(".", "\\.")}'`));
  for (const role of REVOKED_ROLES) assert.match(deleteSql, new RegExp(`'${role}'`));
  assert.equal(new Set(SCREEN_KEYS).size, 8);
  assert.equal(new Set(REVOKED_ROLES).size, 11);
});

if (!process.env.DATABASE_URL) {
  test("[CA-01][T-01] drill PostgreSQL exige DATABASE_URL", {
    skip: "Use a instancia PostgreSQL propria ou o job backend-postgres.",
  });
} else {
  test("[CA-01][T-01] migrate revoga somente os grants antigos e reaplicacao converge", async () => {
    const [{ createPrismaClient }, { PrismaCoreSaasStore }] = await Promise.all([
      import("../src/database/pg-connection.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
    ]);
    const db = createPrismaClient(process.env.DATABASE_URL!);
    const sql = (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");

    let createdTenantId: string | undefined;
    try {
      const keys = await db.$queryRawUnsafe<Array<{ key: string }>>(
        "SELECT key FROM permissions WHERE key = ANY($1::text[]) ORDER BY key",
        [...SCREEN_KEYS],
      );
      assert.deepEqual(
        keys.map((row) => row.key),
        [...SCREEN_KEYS].sort(),
        "as oito chaves permanecem cadastradas uma vez",
      );

      await db.$transaction(async (tx) => {
        const existing = await tx.$queryRawUnsafe<Array<{ key: string }>>(
          "SELECT key FROM roles WHERE tenant_id IS NULL AND key = ANY($1::text[])",
          [...REVOKED_ROLES],
        );
        const existingKeys = new Set(existing.map((row) => row.key));
        const createdRoleKeys = REVOKED_ROLES.filter((role) => !existingKeys.has(role));
        await tx.$executeRawUnsafe(
          `INSERT INTO roles (key, name, scope)
           SELECT role_key, role_key, 'system' FROM unnest($1::text[]) AS role_key
            WHERE NOT EXISTS (
              SELECT 1 FROM roles existing WHERE existing.tenant_id IS NULL AND existing.key = role_key
            )`,
          [...REVOKED_ROLES],
        );
        await tx.$executeRawUnsafe(
          `INSERT INTO role_permissions (role_id, permission_id)
           SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
            WHERE r.tenant_id IS NULL AND r.key = ANY($1::text[]) AND p.key = ANY($2::text[])
           ON CONFLICT (role_id, permission_id) DO NOTHING`,
          [...REVOKED_ROLES],
          [...SCREEN_KEYS],
        );
        await tx.$executeRawUnsafe(
          `INSERT INTO permissions (key, description) VALUES ($1, 'Sentinela alheia ao bloco Frota')`,
          UNRELATED_KEY,
        );
        await tx.$executeRawUnsafe(
          `INSERT INTO role_permissions (role_id, permission_id)
           SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
            WHERE r.tenant_id IS NULL AND r.key = ANY($1::text[]) AND p.key = $2`,
          [...REVOKED_ROLES],
          UNRELATED_KEY,
        );

        for (const statement of sqlBody(sql)) await tx.$executeRawUnsafe(statement);
        for (const statement of sqlBody(sql)) await tx.$executeRawUnsafe(statement);

        const targetAfter = await tx.$queryRawUnsafe<Array<{ role: string; permission: string }>>(
          `SELECT r.key AS role, p.key AS permission FROM role_permissions rp
            JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
           WHERE r.tenant_id IS NULL AND r.key = ANY($1::text[]) AND p.key = ANY($2::text[])
           ORDER BY 1, 2`,
          [...REVOKED_ROLES],
          [...SCREEN_KEYS],
        );
        assert.deepEqual(targetAfter, [], "nenhum grant alvo sobrevive");
        const unrelatedAfter = await tx.$queryRawUnsafe<Array<{ role: string }>>(
          `SELECT r.key AS role FROM role_permissions rp
            JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
           WHERE r.tenant_id IS NULL AND r.key = ANY($1::text[]) AND p.key = $2 ORDER BY 1`,
          [...REVOKED_ROLES],
          UNRELATED_KEY,
        );
        assert.deepEqual(unrelatedAfter.map((row) => row.role), [...REVOKED_ROLES].sort());

        await tx.$executeRawUnsafe("DELETE FROM permissions WHERE key = $1", UNRELATED_KEY);
        if (createdRoleKeys.length > 0) {
          await tx.$executeRawUnsafe(
            "DELETE FROM roles WHERE tenant_id IS NULL AND key = ANY($1::text[])",
            [...createdRoleKeys],
          );
        }
      });

      const tenant = await new PrismaCoreSaasStore(db).createTenant({
        name: `Frota SEG ${randomUUID()}`,
      });
      createdTenantId = tenant.id;
      assert.deepEqual(tenant.modules, [], "organizacao importada nasce sem vehicles e telemetry");
      const persisted = await db.tenant.findUniqueOrThrow({ where: { id: tenant.id }, select: { modules: true } });
      assert.deepEqual(persisted.modules, []);
    } finally {
      if (createdTenantId) {
        await db.$transaction([
          db.auditLog.deleteMany({ where: { tenant_id: createdTenantId } }),
          db.tenant.delete({ where: { id: createdTenantId } }),
        ]);
      }
      await db.$disconnect();
    }
  });
}
