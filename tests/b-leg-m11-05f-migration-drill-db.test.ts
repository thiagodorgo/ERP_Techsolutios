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
const MIGRATION = "20261204110000_add_mfa_login_challenge";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

function statements(): string[] {
  return sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n")
    .split(/;\s*\n/).map((value) => value.replace(/;\s*$/, "").trim())
    .filter((value) => value && !/^(BEGIN|COMMIT)$/i.test(value));
}

test("T-D5 migração do desafio é atômica, aditiva e força RLS", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.match(sql, /CREATE TABLE "mfa_login_challenges"/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /current_setting\('app\.current_tenant_id'/);
  assert.doesNotMatch(sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n"), /^\s*(?:UPDATE|DELETE)\s+/im);
});

if (!connectionString) {
  test("T-D5 drill por prefixo exige DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  let db: ReturnType<typeof createPrismaClient> | undefined;
  let databaseName: string | undefined;
  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("T-D5 cada prefixo falho volta inteiro e o arquivo completo aplica", async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_m1105f_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString); target.pathname = `/${databaseName}`;
    const drillUrl = target.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: drillUrl }, stdio: "pipe", timeout: 900_000 });
    db = createPrismaClient(drillUrl);
    await removeObjects(db);
    assert.equal(await objectCount(db), 0);
    const body = statements();
    for (let prefix = 1; prefix <= body.length; prefix += 1) {
      await assert.rejects(db.$transaction([
        ...body.slice(0, prefix).map((statement) => db!.$executeRawUnsafe(statement)),
        db.$executeRawUnsafe(`SELECT * FROM m1105f_prefix_failure_${prefix}`),
      ]));
      assert.equal(await objectCount(db), 0, `prefixo ${prefix}`);
    }
    await db.$transaction(body.map((statement) => db!.$executeRawUnsafe(statement)));
    assert.equal(await objectCount(db), 5);
  });
}

async function removeObjects(db: ReturnType<typeof createPrismaClient>) {
  await db.$executeRawUnsafe('DROP TABLE "mfa_login_challenges"');
  await db.$executeRawUnsafe('ALTER TABLE "mfa_enrollments" DROP COLUMN "failed_attempts", DROP COLUMN "locked_until"');
  await db.$executeRawUnsafe('ALTER TABLE "auth_sessions" DROP COLUMN "second_factor_at", DROP COLUMN "second_factor_method"');
}

async function objectCount(db: ReturnType<typeof createPrismaClient>): Promise<number> {
  const [row] = await db.$queryRawUnsafe<Array<{ count: number }>>(`
    SELECT (
      SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name='mfa_login_challenges'
    ) + (
      SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='mfa_enrollments' AND column_name IN ('failed_attempts','locked_until')
    ) + (
      SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='auth_sessions' AND column_name IN ('second_factor_at','second_factor_method')
    ) AS count
  `);
  return Number(row!.count);
}
