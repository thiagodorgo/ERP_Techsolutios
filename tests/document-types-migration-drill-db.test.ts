import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { grantStatements } from "./helpers/migration-grant-statements.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";

const TABLE_MIGRATION = "20261202000000_add_document_types";
const GRANTS_MIGRATION = "20261202010000_grant_document_types_permissions";
const tableMigrationUrl = new URL(
  `../prisma/migrations/${TABLE_MIGRATION}/migration.sql`,
  import.meta.url,
);
const grantsMigrationUrl = new URL(
  `../prisma/migrations/${GRANTS_MIGRATION}/migration.sql`,
  import.meta.url,
);

test("B-LEG-M12-03 G1: migrações são transacionais, tenant-first e provisionam os grants", async () => {
  const tableSql = (await readFile(tableMigrationUrl, "utf8")).replaceAll("\r\n", "\n");
  const grantsSql = (await readFile(grantsMigrationUrl, "utf8")).replaceAll("\r\n", "\n");

  for (const sql of [tableSql, grantsSql]) {
    assert.match(sql, /^--[\s\S]*?\nBEGIN;\n/);
    assert.match(sql, /\nCOMMIT;\s*$/);
  }

  assert.equal(tableSql.includes('CREATE TABLE "document_types"'), true);
  assert.match(
    tableSql,
    /CREATE UNIQUE INDEX "document_types_tenant_id_short_name_key" ON "document_types"\("tenant_id", "short_name"\)/,
  );
  assert.match(
    tableSql,
    /FOREIGN KEY \("tenant_id"\) REFERENCES "tenants"\("id"\) ON DELETE RESTRICT/,
  );
  assert.equal(tableSql.includes('ALTER TABLE "document_types" FORCE ROW LEVEL SECURITY'), true);
  assert.match(
    tableSql,
    /USING \(tenant_id = NULLIF\(current_setting\('app\.current_tenant_id', true\), ''\)::uuid\)/,
  );

  assert.equal(grantsSql.includes("'document_types:read'"), true);
  assert.equal(grantsSql.includes("'document_types:manage'"), true);
  assert.match(grantsSql, /r\.key IN \('super_admin', 'tenant_admin', 'manager', 'finance'\)/);
});

test("B-LEG-M12-03 G2: banco aplicado contém a tabela, RLS FORCE e os grants persistentes", async () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) return;

  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(databaseUrl);
  try {
    const table = await db.$queryRawUnsafe<Array<{ forceRls: boolean }>>(
      `SELECT relforcerowsecurity AS "forceRls" FROM pg_class WHERE oid = 'document_types'::regclass`,
    );
    assert.deepEqual(table, [{ forceRls: true }]);

    // O job `backend` só roda `prisma migrate deploy` (sem seed): os papéis globais do grant não existem.
    // A suíte os garante (mesma trava do provisionamento) e re-aplica o corpo de grant da própria migração.
    const expectedRoles = ["finance", "manager", "super_admin", "tenant_admin"];
    for (const key of expectedRoles) {
      await ensureSharedGlobalRole(db, { key });
    }
    await db.$transaction(grantStatements(GRANTS_MIGRATION).map((statement) => db.$executeRawUnsafe(statement)));

    const grants = await db.$queryRawUnsafe<Array<{ permission: string; role: string; global: boolean }>>(
      `SELECT DISTINCT p.key AS permission, r.key AS role, (r.tenant_id IS NULL) AS global
         FROM role_permissions rp
         JOIN permissions p ON p.id = rp.permission_id
         JOIN roles r ON r.id = rp.role_id
        WHERE p.key IN ('document_types:read', 'document_types:manage')
          AND r.tenant_id IS NULL
        ORDER BY p.key, r.key`,
    );

    for (const permission of ["document_types:manage", "document_types:read"]) {
      assert.deepEqual(
        grants.filter((row) => row.global && row.permission === permission).map((row) => row.role),
        expectedRoles,
      );
    }
    for (const row of grants.filter((entry) => !entry.global)) {
      assert.ok(expectedRoles.includes(row.role), `papel de organização fora da lista: ${row.role} ${row.permission}`);
    }
  } finally {
    await db.$disconnect();
  }
});
