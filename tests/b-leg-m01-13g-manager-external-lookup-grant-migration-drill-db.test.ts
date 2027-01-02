import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const MIGRATION_NAME = "20261220201359_m01_13g_manager_external_lookup_grant";
const MIGRATION_URL = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);
const PERMISSION = "parties:external_lookup";
const NEGATIVE_ROLES = ["auditor", "field_technician", "finance", "inventory", "support"];
const BANCO_SEMEADO = process.env.RBAC_DB_PARITY === "1";
const MOTIVO_BANCO_NAO_SEMEADO =
  "RBAC_DB_PARITY não é 1: T-13G-05/06 exigem banco provisionado por migrate + seed";

async function migration() {
  const sql = (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");
  const insert = sql.match(/BEGIN;\n([\s\S]+)\nCOMMIT;\s*$/)?.[1]?.trim();
  assert.ok(insert, "a sentença fica entre BEGIN e COMMIT");
  return { sql, insert };
}

async function countPair(
  db: { $queryRawUnsafe<T>(query: string, ...values: unknown[]): Promise<T> },
  role: string,
) {
  const rows = await db.$queryRawUnsafe<Array<{ total: bigint }>>(
    `SELECT COUNT(*)::bigint AS total
       FROM role_permissions rp
       JOIN roles r ON r.id = rp.role_id
       JOIN permissions p ON p.id = rp.permission_id
      WHERE r.key = $1 AND r.tenant_id IS NULL AND p.key = $2`,
    role,
    PERMISSION,
  );
  return Number(rows[0]?.total ?? 0n);
}

test("T-13G-00 contrato da migração é transacional, idempotente e restrito ao manager", async () => {
  const { sql, insert } = await migration();
  assert.match(sql, /^--[^\n]+\nBEGIN;\n/);
  assert.match(sql, /\nCOMMIT;\s*$/);
  assert.equal((sql.match(/WHERE r\.key='manager' AND r\.tenant_id IS NULL/g) ?? []).length, 1);
  assert.match(sql, /ON CONFLICT \(role_id, permission_id\) DO NOTHING;/);
  assert.doesNotMatch(sql, /\b(?:DROP|DELETE\s+FROM|UPDATE|ALTER)\b/i);
  assert.ok(insert);
});

if (!BANCO_SEMEADO) console.info(`PULADOS: ${MOTIVO_BANCO_NAO_SEMEADO}`);

if (BANCO_SEMEADO) test("T-13G-05 migração concede a chave só ao manager global e reaplicar mantém uma linha", async () => {
  const { insert } = await migration();
  assert.ok(process.env.DATABASE_URL, "RBAC_DB_PARITY=1 exige DATABASE_URL");

  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(process.env.DATABASE_URL);
  try {
    assert.equal(await countPair(db, "manager"), 1);
    for (const role of NEGATIVE_ROLES) assert.equal(await countPair(db, role), 0, role);
    let reapplied = false;
    await assert.rejects(
      db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(insert);
        assert.equal(await countPair(tx, "manager"), 1, "reaplicar é idempotente");
        for (const role of NEGATIVE_ROLES) assert.equal(await countPair(tx, role), 0, role);
        reapplied = true;
        throw new Error("rollback-reapply-m01-13g");
      }),
      /rollback-reapply-m01-13g/,
    );
    assert.equal(reapplied, true);
  } finally {
    await db.$disconnect();
  }
});

if (BANCO_SEMEADO) test("T-13G-06 falha entre o INSERT e o COMMIT desfaz a concessão", async () => {
  const { insert } = await migration();
  assert.ok(process.env.DATABASE_URL, "RBAC_DB_PARITY=1 exige DATABASE_URL");

  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(process.env.DATABASE_URL);
  let observedRollback = false;
  try {
    await assert.rejects(
      db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        await tx.$executeRawUnsafe(
          `DELETE FROM role_permissions
            WHERE role_id = (SELECT id FROM roles WHERE key = 'manager' AND tenant_id IS NULL)
              AND permission_id = (SELECT id FROM permissions WHERE key = $1)`,
          PERMISSION,
        );
        await tx.$executeRawUnsafe("SAVEPOINT before_m01_13g_insert");
        await tx.$executeRawUnsafe(insert);
        assert.equal(await countPair(tx, "manager"), 1);
        try {
          await tx.$queryRawUnsafe("SELECT 1/0");
        } catch {
          await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT before_m01_13g_insert");
        }
        assert.equal(await countPair(tx, "manager"), 0, "o savepoint desfez a sentença");
        observedRollback = true;
        throw new Error("rollback-outer-m01-13g");
      }),
      /rollback-outer-m01-13g/,
    );
    assert.equal(observedRollback, true);
    assert.equal(await countPair(db, "manager"), 1, "a transação externa preservou o estado migrado");
  } finally {
    await db.$disconnect();
  }
});
