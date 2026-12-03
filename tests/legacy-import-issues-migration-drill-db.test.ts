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
const MIGRATION = "20261201190000_add_legacy_import_issue";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replaceAll("\r\n", "\n");

function bodyStatements(): string[] {
  return sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n")
    .split(/;\s*\n/).map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

test("B-LEG-M14-06 G1: migração multipasso tem transação explícita", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(bodyStatements().length, 11);
});

if (!connectionString) {
  test("B-LEG-M14-06 · drill por prefixo exige DATABASE_URL e CREATE DATABASE", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  let db: ReturnType<typeof createPrismaClient> | undefined;
  let databaseName: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("B-LEG-M14-06 G2: todo prefixo falho reverte tabela e grants; corpo íntegro reaplica", async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_legacy_issue_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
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
    await removeMigrationObjects(db);
    assert.deepEqual(await migrationObjects(db), { tables: 0, permissions: 0, grants: 0 });
    await seedDrillRoles(db);

    const statements = bodyStatements();
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      await assert.rejects(db.$transaction([
        ...statements.slice(0, prefix).map((statement) => db!.$executeRawUnsafe(statement)),
        db.$executeRawUnsafe(`SELECT * FROM legacy_issue_prefix_failure_${prefix}`),
      ]));
      assert.deepEqual(await migrationObjects(db), { tables: 0, permissions: 0, grants: 0 }, `prefixo ${prefix}`);
    }

    await db.$transaction(statements.map((statement) => db!.$executeRawUnsafe(statement)));
    assert.deepEqual(await migrationObjects(db), { tables: 1, permissions: 3, grants: 5 });
  });
}

async function seedDrillRoles(db: ReturnType<typeof createPrismaClient>): Promise<void> {
  await db.$executeRawUnsafe(`INSERT INTO roles (key, name, scope) VALUES ('tenant_admin', 'Admin da organização', 'tenant')`);
  await db.$executeRawUnsafe(`INSERT INTO roles (key, name, scope) VALUES ('finance', 'Financeiro', 'tenant')`);
}

async function removeMigrationObjects(db: ReturnType<typeof createPrismaClient>): Promise<void> {
  await db.$executeRawUnsafe("DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE key LIKE 'legacy_import:%')");
  await db.$executeRawUnsafe("DELETE FROM permissions WHERE key LIKE 'legacy_import:%'");
  await db.$executeRawUnsafe('DROP TABLE "legacy_import_issues"');
}

async function migrationObjects(db: ReturnType<typeof createPrismaClient>) {
  const [row] = await db.$queryRawUnsafe<Array<{ tables: number; permissions: number; grants: number }>>(
    `SELECT
       (SELECT count(*)::int FROM pg_class WHERE relkind='r' AND relname='legacy_import_issues') AS tables,
       (SELECT count(*)::int FROM permissions WHERE key IN ('legacy_import:read','legacy_import:hold_resolve','legacy_import:read_holds')) AS permissions,
       (SELECT count(*)::int FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE p.key IN ('legacy_import:read','legacy_import:hold_resolve','legacy_import:read_holds')) AS grants`,
  );
  return row!;
}
