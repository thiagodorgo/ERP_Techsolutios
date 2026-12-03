import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261202020000_add_legacy_reconciliation_results";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replaceAll("\r\n", "\n");

function bodyStatements(): string[] {
  return sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n")
    .split(/;\s*\n/).map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

test("B-LEG-M14-09 G1: migração multipasso tem transação explícita", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(bodyStatements().length, 10);
});

if (!connectionString) {
  test("B-LEG-M14-09 · drill por prefixo exige DATABASE_URL e CREATE DATABASE", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  let db: ReturnType<typeof createPrismaClient> | undefined;
  let databaseName: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("B-LEG-M14-09 G2: cada prefixo falho reverte tabela e permissão; corpo íntegro reaplica", async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_legacy_reconcile_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const drillUrl = target.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT, env: { ...process.env, DATABASE_URL: drillUrl }, stdio: "pipe", timeout: 900_000,
    });
    db = createPrismaClient(drillUrl);
    await db.$executeRawUnsafe("DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE key = 'legacy_import:read_reconciliation')");
    await db.$executeRawUnsafe("DELETE FROM permissions WHERE key = 'legacy_import:read_reconciliation'");
    await db.$executeRawUnsafe('DROP TABLE "legacy_reconciliation_results"');
    await db.$executeRawUnsafe("INSERT INTO roles (key, name, scope) VALUES ('tenant_admin', 'Admin da organização', 'tenant')");
    await db.$executeRawUnsafe("INSERT INTO roles (key, name, scope) VALUES ('finance', 'Financeiro', 'tenant')");

    for (let prefix = 1; prefix <= bodyStatements().length; prefix += 1) {
      await assert.rejects(db.$transaction([
        ...bodyStatements().slice(0, prefix).map((statement) => db!.$executeRawUnsafe(statement)),
        db.$executeRawUnsafe(`SELECT * FROM legacy_reconcile_prefix_failure_${prefix}`),
      ]));
      assert.deepEqual(await migrationObjects(db), { tables: 0, permissions: 0, grants: 0 }, `prefixo ${prefix}`);
    }

    await db.$transaction(bodyStatements().map((statement) => db!.$executeRawUnsafe(statement)));
    assert.deepEqual(await migrationObjects(db), { tables: 1, permissions: 1, grants: 2 });
  });
}

async function migrationObjects(db: ReturnType<typeof createPrismaClient>) {
  const [row] = await db.$queryRawUnsafe<Array<{ tables: number; permissions: number; grants: number }>>(
    `SELECT
       (SELECT count(*)::int FROM pg_class WHERE relkind='r' AND relname='legacy_reconciliation_results') AS tables,
       (SELECT count(*)::int FROM permissions WHERE key='legacy_import:read_reconciliation') AS permissions,
       (SELECT count(*)::int FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE p.key='legacy_import:read_reconciliation') AS grants`,
  );
  return row!;
}
