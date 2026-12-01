import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const MIGRATION_NAME = "20261201010000_grant_legacy_archive_permissions";
const MIGRATION_URL = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);
const KEYS = [
  "legacy_archive:read", "legacy_archive:read_financial", "legacy_archive:export", "legacy_archive:read_yard",
  "legacy_archive:read_people", "legacy_archive:read_access_log", "legacy_archive:read_media",
] as const;

test("B-LEG-M14-03 M1: migração é transacional, ativa só sete chaves e amplia o tipo de aprovação", async () => {
  const sql = (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");
  assert.match(sql, /^--[\s\S]*?\nBEGIN;\n/);
  assert.match(sql, /'legacy_archive_export'/);
  assert.equal(KEYS.filter((key) => sql.includes(`('${key}'`)).length, KEYS.length);
  for (const future of ["legacy_archive:promote", "legacy_import:read", "platform:legacy-import:read"]) assert.equal(sql.includes(future), false);
  assert.match(sql, /\nCOMMIT;\s*$/);
});

test("B-LEG-M14-03 M2: catálogo PostgreSQL aplicado preserva a matriz de grants", async () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) return;
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(databaseUrl);
  try {
    const constraints = await db.$queryRawUnsafe<Array<{ definition: string }>>(
      `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname = 'operational_approvals_entity_type_check'`,
    );
    assert.match(constraints[0]?.definition ?? "", /legacy_archive_export/);
    const rows = await db.$queryRawUnsafe<Array<{ role: string; permission: string }>>(
      `SELECT r.key AS role, p.key AS permission FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE p.key = ANY($1::text[]) ORDER BY 1,2`,
      [...KEYS],
    );
    const actual = new Set(rows.map((row) => `${row.role}:${row.permission}`));
    for (const role of ["inventory", "field_technician", "support"]) {
      for (const key of KEYS) assert.equal(actual.has(`${role}:${key}`), false, `${role} não recebe ${key}`);
    }
    assert.equal(actual.has("finance:legacy_archive:export"), true);
    assert.equal(actual.has("auditor:legacy_archive:read_people"), true);
  } finally {
    await db.$disconnect();
  }
});
