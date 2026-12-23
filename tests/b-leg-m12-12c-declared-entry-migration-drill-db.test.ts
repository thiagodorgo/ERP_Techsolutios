import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";

// B-LEG-M12-12C (T-D1) — drill da migração aditiva da data de entrada DECLARADA (`declared_entered_at`). O guard de
// transação (scripts/migration-transaction-guard.mjs, G6) exige o nome do diretório citado num drill. A parte estática
// roda sempre; a parte com banco confere a coluna na base migrada (DATABASE_URL) e faz o drill por prefixo numa base
// PRÓPRIA e descartável: cada prefixo do arquivo real, seguido de uma sentença inválida, tem de deixar o estado igual
// ao inicial (nada aplicado pela metade).

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261206120000_add_impound_declared_entry_date";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

function executableLines(): string[] {
  return sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
}

function bodyStatements(): string[] {
  return executableLines().join("\n")
    .split(/;\s*(?:\n|$)/).map((statement) => statement.trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

test("T-D1 (estático): BEGIN/COMMIT nas pontas, nenhum controle de transação no meio, só ADD COLUMN anulável sem DEFAULT", () => {
  const lines = executableLines();
  assert.equal(lines[0]?.trim(), "BEGIN;");
  assert.equal(lines.at(-1)?.trim(), "COMMIT;");
  assert.equal(lines.filter((line) => /^(BEGIN|COMMIT|START TRANSACTION|END|ROLLBACK|SAVEPOINT)\b/i.test(line.trim())).length, 2);
  assert.deepEqual(bodyStatements().map((statement) => statement.replace(/\s+/g, " ")), ['ALTER TABLE "impound_processes" ADD COLUMN "declared_entered_at" TIMESTAMPTZ(6)']);
  // Os comentários do arquivo explicam o que NÃO se faz; a regra vale para as sentenças executáveis.
  const code = lines.join("\n");
  assert.doesNotMatch(code, /NOT NULL/i, "a coluna nova não obriga valor nos processos que já existem");
  assert.doesNotMatch(code, /\bDEFAULT\b/i, "sem DEFAULT: o processo antigo não ganha data declarada inventada");
  assert.doesNotMatch(code, /\bDROP\b/i);
  assert.doesNotMatch(code, /\bALTER COLUMN\b/i);
  assert.doesNotMatch(code, /\bUPDATE\b|\bDELETE\s+FROM\b|\bTRUNCATE\b/i);
});

if (!connectionString) {
  test("T-D1 · coluna e drill por prefixo exigem DATABASE_URL e CREATE DATABASE", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  let db: ReturnType<typeof createPrismaClient> | undefined;
  let databaseName: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("T-D1 (banco): na base migrada a coluna existe, timestamp with time zone e anulável", async () => {
    admin ??= createPrismaClient(connectionString);
    const rows = await admin.$queryRawUnsafe<Array<{ data_type: string; is_nullable: string; column_default: string | null }>>(
      `SELECT data_type, is_nullable, column_default FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'impound_processes' AND column_name = 'declared_entered_at'`,
    );
    assert.deepEqual(rows, [{ data_type: "timestamp with time zone", is_nullable: "YES", column_default: null }]);
  });

  test("T-D1 (drill): todo prefixo seguido de falha reverte; o arquivo inteiro cria a coluna", async () => {
    admin ??= createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_declared_entry_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    db = createPrismaClient(target.toString());
    // Base mínima com a tabela-alvo como a migração anterior a deixa: só o que esta migração toca.
    await db.$executeRawUnsafe('CREATE TABLE "impound_processes" ("id" UUID PRIMARY KEY, "entered_at" TIMESTAMPTZ(6))');
    assert.equal(await columnCount(db), 0, "estado inicial: sem a coluna");

    const statements = bodyStatements();
    assert.ok(statements.length >= 1);
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      await assert.rejects(db.$transaction([
        ...statements.slice(0, prefix).map((statement) => db!.$executeRawUnsafe(statement)),
        db.$executeRawUnsafe(`SELECT * FROM declared_entry_prefix_failure_${prefix}`),
      ]));
      assert.equal(await columnCount(db), 0, `prefixo ${prefix}: nada aplicado pela metade`);
    }
    await db.$transaction(statements.map((statement) => db!.$executeRawUnsafe(statement)));
    assert.equal(await columnCount(db), 1, "o arquivo inteiro cria a coluna");
  });
}

async function columnCount(client: ReturnType<typeof createPrismaClient>): Promise<number> {
  const [row] = await client.$queryRawUnsafe<Array<{ count: number }>>(
    "SELECT count(*)::int AS count FROM information_schema.columns WHERE table_name = 'impound_processes' AND column_name = 'declared_entered_at'",
  );
  return row!.count;
}
