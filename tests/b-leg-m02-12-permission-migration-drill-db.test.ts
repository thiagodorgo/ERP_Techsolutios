import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const MIGRATION_NAME = "20261216093000_add_terms_print_permission";
const MIGRATION_URL = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);
const PERMISSION = "screen:patios:termos:imprimir";

test("B-LEG-M02-12a drill SQL: transactional, uma identidade, zero vínculos e reaplicação segura", async () => {
  const sql = (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");
  assert.match(sql, /^--[\s\S]*?\nBEGIN;\n/);
  assert.equal(sql.includes(`('${PERMISSION}'`), true);
  assert.match(sql, /ON CONFLICT \(key\) DO NOTHING;/);
  assert.match(sql, /\nCOMMIT;\s*$/);
  // Bloqueada por padrão: NENHUM vínculo de papel ou grant individual nasce com a chave.
  assert.equal(sql.includes("role_permissions"), false);
  assert.equal(sql.includes("user_permission_grants"), false);
  // A chave aparece EXATAMENTE uma vez (só no INSERT de identidade); sem UPDATE/DELETE/DROP.
  const occurrences = sql.split(`'${PERMISSION}'`).length - 1;
  assert.equal(occurrences, 1, "a chave deve aparecer exatamente uma vez");
  assert.match(sql, /-- SEG-PERM:/);
});

test("B-LEG-M02-12a drill DB: uma identidade, zero role_permissions e zero grants, idempotente", async () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) return;
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(databaseUrl);
  try {
    const before = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id FROM permissions WHERE key = $1`,
      PERMISSION,
    );
    assert.equal(before.length, 1, "exatamente UMA identidade de permissão");

    const binds = await db.$queryRawUnsafe<Array<{ count: number }>>(
      `SELECT count(*)::int AS count FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE p.key = $1`,
      PERMISSION,
    );
    assert.equal(binds[0].count, 0, "zero vínculos role_permissions");

    const grants = await db.$queryRawUnsafe<Array<{ count: number }>>(
      `SELECT count(*)::int AS count FROM user_permission_grants g JOIN permissions p ON p.id = g.permission_id WHERE p.key = $1`,
      PERMISSION,
    );
    assert.equal(grants[0].count, 0, "zero grants individuais");

    await db.$executeRawUnsafe(
      `INSERT INTO permissions (key, description) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING`,
      PERMISSION,
      "Emitir e imprimir os termos do ato do processo de pátio (termo de liberação, termo do arrematante, termo de apresentação para reparo e termo de liberação judicial).",
    );
    const after = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id FROM permissions WHERE key = $1`,
      PERMISSION,
    );
    assert.equal(after.length, 1, "reaplicação não duplica a identidade");
    assert.equal(after[0].id, before[0].id, "reaplicação preserva a identidade existente");
  } finally {
    await db.$disconnect();
  }
});
