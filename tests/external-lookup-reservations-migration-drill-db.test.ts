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

// B-LEG-M08-10 conserto t1-10 — drill por prefixo da migração que cria external_lookup_reservations.
// Molde: tests/leg-m11-02-migration-drill-db.test.ts.
const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261203200000_add_external_lookup_reservations";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

function bodyStatements(): string[] {
  return sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n")
    .split(/;\s*\n/).map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

test("B-LEG-M08-10 t1-10 G1: a migração da reserva tem BEGIN/COMMIT e corpo multipasso", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(bodyStatements().length, 8);
});

if (!connectionString) {
  test("B-LEG-M08-10 t1-10 · drill por prefixo exige DATABASE_URL e CREATE DATABASE", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  let db: ReturnType<typeof createPrismaClient> | undefined;
  let databaseName: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("B-LEG-M08-10 t1-10 G2: todo prefixo falho reverte a tabela da reserva", async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_ext_resv_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const drillUrl = target.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: drillUrl }, stdio: "pipe", timeout: 900_000 });
    db = createPrismaClient(drillUrl);
    await db.$executeRawUnsafe('DROP TABLE "external_lookup_reservations"');
    assert.equal(await objectCount(db), 0);

    const statements = bodyStatements();
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      await assert.rejects(db.$transaction([
        ...statements.slice(0, prefix).map((statement) => db!.$executeRawUnsafe(statement)),
        db.$executeRawUnsafe(`SELECT * FROM external_lookup_prefix_failure_${prefix}`),
      ]));
      assert.equal(await objectCount(db), 0, `prefixo ${prefix}`);
    }
    await db.$transaction(statements.map((statement) => db!.$executeRawUnsafe(statement)));
    assert.equal(await objectCount(db), 1);
    const [forced] = await db.$queryRawUnsafe<Array<{ forced: boolean; policies: number }>>(
      `SELECT c.relforcerowsecurity AS forced, (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies FROM pg_class c WHERE c.oid = 'external_lookup_reservations'::regclass`,
    );
    assert.equal(forced!.forced, true);
    assert.equal(forced!.policies, 1);
  });
}

async function objectCount(db: ReturnType<typeof createPrismaClient>): Promise<number> {
  const [row] = await db.$queryRawUnsafe<Array<{ count: number }>>(
    "SELECT count(*)::int AS count FROM pg_class WHERE relkind='r' AND relname='external_lookup_reservations'",
  );
  return row!.count;
}
