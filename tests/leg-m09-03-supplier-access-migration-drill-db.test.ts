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

// B-LEG-M09-03a-v — T-13-vinculo-drill: drill por prefixo da migração aditiva
// 20261205180000_m09_03_supplier_access_scopes (tabela, CHECK exato, índices únicos parciais por
// dimensão, FKs tenant-first RESTRICT, RLS ENABLE + FORCE e política de isolamento).

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261205180000_m09_03_supplier_access_scopes";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

function bodyStatements(): string[] {
  return sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n")
    .split(/;\s*\n/).map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

test("T-13-vinculo-drill G1: transação explícita, aditiva, FKs tenant-first RESTRICT e RLS", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(/\b(?:DROP|RENAME|TRUNCATE)\b/i.test(executable.join("\n")), false);
  assert.equal(bodyStatements().length, 19, "o drill exercita cada prefixo do arquivo real");
  assert.match(sql, /supplier_access_scopes_exact_scope_check/);
  for (const column of ["supplier_id", "branch_id", "yard_id", "jurisdiction_profile_id", "created_by", "updated_by"]) {
    assert.ok(sql.includes(`FOREIGN KEY ("tenant_id", "${column}")`), `FK tenant-first ausente para ${column}`);
  }
  assert.equal((sql.match(/ON DELETE RESTRICT/g) ?? []).length, 7);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /current_setting\('app\.current_tenant_id', true\)/);
});

if (!connectionString) {
  test("T-13-vinculo-drill · drill por prefixo exige DATABASE_URL e CREATE DATABASE", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  let db: ReturnType<typeof createPrismaClient> | undefined;
  let databaseName: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("T-13-vinculo-drill G2: todo prefixo falho reverte tabela, índices, restrições e política", async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_supplier_scope_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const drillUrl = target.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: drillUrl }, stdio: "pipe", timeout: 900_000 });
    db = createPrismaClient(drillUrl);
    assert.deepEqual(await objectCounts(db), { tables: 1, indexes: 9, constraints: 9, policies: 1, forced: 1 });
    await db.$executeRawUnsafe('DROP TABLE "supplier_access_scopes"');
    assert.deepEqual(await objectCounts(db), { tables: 0, indexes: 0, constraints: 0, policies: 0, forced: 0 });

    const statements = bodyStatements();
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      await assert.rejects(db.$transaction([
        ...statements.slice(0, prefix).map((statement) => db!.$executeRawUnsafe(statement)),
        db.$executeRawUnsafe(`SELECT * FROM supplier_access_scope_prefix_failure_${prefix}`),
      ]));
      assert.deepEqual(await objectCounts(db), { tables: 0, indexes: 0, constraints: 0, policies: 0, forced: 0 }, `prefixo ${prefix}`);
    }
    await db.$transaction(statements.map((statement) => db!.$executeRawUnsafe(statement)));
    assert.deepEqual(await objectCounts(db), { tables: 1, indexes: 9, constraints: 9, policies: 1, forced: 1 });
  });
}

async function objectCounts(db: ReturnType<typeof createPrismaClient>) {
  const [row] = await db.$queryRawUnsafe<Array<{ tables: number; indexes: number; constraints: number; policies: number; forced: number }>>(
    `SELECT
       (SELECT count(*)::int FROM pg_class WHERE relkind = 'r' AND relname = 'supplier_access_scopes') AS tables,
       (SELECT count(*)::int FROM pg_indexes WHERE tablename = 'supplier_access_scopes') AS indexes,
       (SELECT count(*)::int FROM pg_constraint WHERE conname LIKE 'supplier_access_scopes_%') AS constraints,
       (SELECT count(*)::int FROM pg_policies WHERE tablename = 'supplier_access_scopes') AS policies,
       (SELECT count(*)::int FROM pg_class WHERE relname = 'supplier_access_scopes' AND relrowsecurity AND relforcerowsecurity) AS forced`,
  );
  return row!;
}
