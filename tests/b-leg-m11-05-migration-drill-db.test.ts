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
const MIGRATION = "20261202020000_add_account_security_flows";
const TABLES = [
  "user_invitations",
  "password_recovery_challenges",
  "mfa_enrollments",
  "mfa_recovery_codes",
] as const;
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8")
  .replace(/\r\n/g, "\n");
const meteringCensus = readFileSync(
  path.join(ROOT, "src", "modules", "subscription-billing", "metering", "censored-tables.ts"),
  "utf8",
);

function bodyStatements(): string[] {
  return sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

test("B-LEG-M11-05 G1: migração é atômica, tenant-first e guarda somente hashes", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(bodyStatements().length, 25);
  assert.match(sql, /FOREIGN KEY \("tenant_id", "user_id"\)/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/g);
  assert.match(sql, /FORCE ROW LEVEL SECURITY/g);
  assert.match(sql, /current_setting\('app\.current_tenant_id'/);
  assert.match(sql, /"token_hash" CHAR\(64\)/);
  assert.match(sql, /"code_hash" CHAR\(64\)/);
  assert.doesNotMatch(sql, /"token"\s+TEXT|"recovery_code"\s+TEXT|"totp_secret"\s+TEXT/);
});

test("B-LEG-M11-05 C7/T-MED-db-8: as quatro tabelas entram no censo gerado de uso", () => {
  for (const table of TABLES) {
    assert.match(meteringCensus, new RegExp(`"${table}",`), `tabela ausente do censo: ${table}`);
  }
});

if (!connectionString) {
  test("B-LEG-M11-05 · drill por prefixo exige DATABASE_URL e CREATE DATABASE", {
    skip: "Executado no backend-postgres do CI.",
  });
} else {
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  let db: ReturnType<typeof createPrismaClient> | undefined;
  let databaseName: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    }
    await admin?.$disconnect();
  });

  test("B-LEG-M11-05 G2: cada prefixo falho reverte as quatro tabelas e o arquivo completo aplica", async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_m11_security_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const drillUrl = target.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: drillUrl },
      stdio: "pipe",
      timeout: 900_000,
    });
    db = createPrismaClient(drillUrl);
    // Tabela posterior (MFA-30) que aponta para o cadastro do segundo fator.
    await db.$executeRawUnsafe('DROP TABLE "trusted_browsers"');
    await db.$executeRawUnsafe('DROP TABLE "mfa_recovery_codes"');
    await db.$executeRawUnsafe('DROP TABLE "mfa_enrollments"');
    await db.$executeRawUnsafe('DROP TABLE "password_recovery_challenges"');
    await db.$executeRawUnsafe('DROP TABLE "user_invitations"');
    assert.equal(await objectCount(db), 0);

    const statements = bodyStatements();
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      await assert.rejects(
        db.$transaction([
          ...statements.slice(0, prefix).map((statement) => db!.$executeRawUnsafe(statement)),
          db.$executeRawUnsafe(`SELECT * FROM account_security_prefix_failure_${prefix}`),
        ]),
      );
      assert.equal(await objectCount(db), 0, `prefixo ${prefix}`);
    }
    await db.$transaction(statements.map((statement) => db!.$executeRawUnsafe(statement)));
    assert.equal(await objectCount(db), TABLES.length);
  });
}

async function objectCount(db: ReturnType<typeof createPrismaClient>): Promise<number> {
  const [row] = await db.$queryRawUnsafe<Array<{ count: number }>>(
    `SELECT count(*)::int AS count FROM pg_class WHERE relkind='r' AND relname = ANY($1::text[])`,
    [...TABLES],
  );
  return row!.count;
}
