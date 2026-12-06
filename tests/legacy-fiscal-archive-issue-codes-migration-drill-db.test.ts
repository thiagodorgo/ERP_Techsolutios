// B-LEG-M07-08 — drill por prefixo da migração que estende a trava de códigos da espera fiscal.
// Sem DATABASE_URL o teste de banco é pulado (roda no backend-postgres do CI); a prova estática roda sempre.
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
const MIGRATION = "20261204140000_add_fiscal_archive_issue_codes";
const PREVIOUS_MIGRATION = "20261201190000_add_legacy_import_issue";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replaceAll("\r\n", "\n");

const OLD_CODES = [
  "DATE_IMPOSSIBLE", "TEST_ROW", "NO_EXIT_DATE", "AMBIGUOUS_OPEN_STATE", "MISSING_MEDIA",
  "ORPHAN_PARENT", "UNKNOWN_CODE", "DUPLICATE_PERSON", "CREDENTIAL_REMOVED", "MONEY_UNEXPLAINED",
];
const NEW_CODES = ["FIS_STATUS_UNKNOWN", "FIS_PROCESS_UNLINKED"];

function bodyStatements(): string[] {
  return sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n")
    .split(/;\s*\n/).map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

function historicalCodeList(): string {
  const previous = readFileSync(path.join(ROOT, "prisma", "migrations", PREVIOUS_MIGRATION, "migration.sql"), "utf8")
    .replaceAll("\r\n", "\n")
    .split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");
  const found = /CONSTRAINT "legacy_import_issues_issue_code_check" CHECK \("issue_code" IN \(([\s\S]*?)\)\)/.exec(previous);
  assert.ok(found, "a migração anterior define o CHECK de códigos");
  return found[1].trim();
}

test("B-LEG-M07-08 G2: migração multipasso tem transação explícita e só recria o CHECK de códigos", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(bodyStatements().length, 2);
  assert.equal(/\b(?:DROP\s+TABLE|TRUNCATE|RENAME|DELETE)\b/i.test(sql), false);
});

if (!connectionString) {
  test("B-LEG-M07-08 · drill por prefixo exige DATABASE_URL e CREATE DATABASE", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  let db: ReturnType<typeof createPrismaClient> | undefined;
  let databaseName: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("B-LEG-M07-08 G6: todo prefixo falho devolve o CHECK antigo; corpo íntegro aceita os códigos FIS_*", async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_legacy_fis_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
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

    const historical = historicalCodeList();
    await db.$transaction([
      db.$executeRawUnsafe(`ALTER TABLE "legacy_import_issues" DROP CONSTRAINT "legacy_import_issues_issue_code_check"`),
      db.$executeRawUnsafe(
        `ALTER TABLE "legacy_import_issues" ADD CONSTRAINT "legacy_import_issues_issue_code_check" CHECK ("issue_code" IN (${historical}))`,
      ),
    ]);

    const original = await constraintDefinition(db);
    for (const code of OLD_CODES) assert.ok(original.includes(`'${code}'`), `código antigo presente: ${code}`);
    for (const code of NEW_CODES) assert.equal(original.includes(`'${code}'`), false, "o CHECK antigo ainda não aceita FIS_*");

    const statements = bodyStatements();
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      await assert.rejects(db.$transaction([
        ...statements.slice(0, prefix).map((statement) => db!.$executeRawUnsafe(statement)),
        db.$executeRawUnsafe(`SELECT * FROM legacy_fiscal_prefix_failure_${prefix}`),
      ]));
      assert.equal(await constraintDefinition(db), original, `prefixo ${prefix} reverteu para o CHECK antigo`);
    }

    await db.$transaction(statements.map((statement) => db!.$executeRawUnsafe(statement)));
    const extended = await constraintDefinition(db);
    for (const code of [...OLD_CODES, ...NEW_CODES]) assert.ok(extended.includes(`'${code}'`), `código aceito: ${code}`);
    assert.equal(extended.includes("'CODIGO_INVENTADO'"), false);
  });
}

async function constraintDefinition(db: ReturnType<typeof createPrismaClient>): Promise<string> {
  const rows = await db.$queryRawUnsafe<Array<{ definition: string }>>(
    `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname = 'legacy_import_issues_issue_code_check'`,
  );
  assert.equal(rows.length, 1, "o CHECK de códigos existe exatamente uma vez");
  return rows[0]!.definition;
}
