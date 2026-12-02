import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const MIGRATION_NAME = "20261202000000_add_geographic_codes";
const MIGRATION_URL = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);

test("B-LEG-M12-01 G1: migração é transacional, cria a tabela e concede catálogo geográfico e tela aos papéis", async () => {
  const sql = (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");
  assert.match(sql, /^--[\s\S]*?\nBEGIN;\n/);
  assert.equal(sql.includes('CREATE TABLE "geographic_codes"'), true);
  assert.equal(sql.includes("'geographic:read'"), true);
  assert.equal(sql.includes("'geographic:manage'"), true);
  assert.equal(sql.includes("'screen:registry.cities'"), true);
  assert.match(sql, /p\.key = 'screen:registry\.cities'/);
  assert.match(sql, /'legacy_unit_authority_manager'/);
  assert.match(sql, /r\.key = 'tenant_admin'/);
  // Catálogo global NUNCA é "atendido": CHECK is_attended exige tenant_id.
  assert.equal(sql.includes('"is_attended" = false OR "tenant_id" IS NOT NULL'), true);
  // RLS: globais legíveis por todos; escrita só do próprio tenant.
  assert.equal(sql.includes("tenant_id IS NULL OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid"), true);
  assert.match(sql, /"kind" = 'MUNICIPIO' AND "code" ~ '\^\[0-9\]\{7\}\$'/);
  assert.match(sql, /"kind" = 'UF' AND "code" ~ '\^\[0-9\]\{2\}\$'/);
  assert.match(sql, /WITH CHECK \(tenant_id IS NULL OR tenant_id = NULLIF\(current_setting\('app\.current_tenant_id', true\), ''\)::uuid\)/);
  assert.match(sql, /\nCOMMIT;\s*$/);
});

test("B-LEG-M12-01 G2: catálogo PostgreSQL aplicado tem a tabela e os grants", async () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) return;
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(databaseUrl);
  try {
    const roles = await db.$queryRawUnsafe<Array<{ role: string }>>(
      `SELECT r.key AS role FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE p.key = 'geographic:read' ORDER BY 1`,
    );
    assert.ok(roles.some((row) => row.role === "tenant_admin"));
    assert.ok(roles.some((row) => row.role === "manager"));
    assert.ok(roles.some((row) => row.role === "support"));
    const manage = await db.$queryRawUnsafe<Array<{ role: string }>>(
      `SELECT r.key AS role FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE p.key = 'geographic:manage' ORDER BY 1`,
    );
    // O provisionamento dá o catálogo integral a super_admin (provision-rbac.ts exclui só platform_admin);
    // a migração concede geographic:manage a tenant_admin. Logo o banco aplicado tem exatamente estes dois.
    assert.deepEqual(manage.map((row) => row.role), ["super_admin", "tenant_admin"]);
  } finally {
    await db.$disconnect();
  }
});
