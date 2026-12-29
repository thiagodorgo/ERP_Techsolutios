// B-LEG-IMPRESSOS-F2d — drill da migração 20270110134400_add_term_template_to_branches_and_yards: aditiva, com padrão
// nas linhas que já existiam, restrição pela lista fechada nas duas tabelas, RLS preservada e rollback do cabeçalho.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";

import { createPrismaClient } from "../src/database/pg-connection.js";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20270110134400_add_term_template_to_branches_and_yards";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");
const TABLES = ["branches", "yards"] as const;
const IDS = { branches: "00000613-0005-4000-8000-000000000002", yards: "00000613-0005-4000-8000-000000000003" } as const;
const TENANT = "00000613-0005-4000-8000-000000000001";

const body = sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n")
  .split(/;\s*\n/).map((statement) => statement.trim()).filter((statement) => statement && !/^(BEGIN|COMMIT);?$/i.test(statement));
const rollback = sql.split("\n").map((line) => /^--\s+(ALTER TABLE .*);$/.exec(line)?.[1]).filter((line): line is string => Boolean(line));

test("T-F2d-db-01 (forma): BEGIN/COMMIT, só acréscimo e rollback no cabeçalho", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0], "BEGIN;");
  assert.equal(executable.at(-1), "COMMIT;");
  assert.equal(body.length, 2);
  assert.equal(rollback.length, 2);
  assert.doesNotMatch(body.join("\n"), /\b(DROP|UPDATE|DELETE|INSERT)\b/i);
});

if (!connectionString) {
  test("F2d · drill da migração exige DATABASE_URL e CREATE DATABASE", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  let db: ReturnType<typeof createPrismaClient>;
  let databaseName: string | undefined;

  before(async () => {
    admin = createPrismaClient(connectionString);
    const target = new URL(connectionString);
    const base = decodeURIComponent(target.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_f2d_term_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(-63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    target.pathname = `/${databaseName}`;
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe", timeout: 900_000,
    });
    db = createPrismaClient(target.toString());
    // Volta ao banco de antes da migração, grava as linhas antigas e reaplica o corpo do arquivo.
    for (const statement of rollback) await db.$executeRawUnsafe(statement);
    assert.deepEqual(await columns(), [], "o rollback do cabeçalho tira as duas colunas");
    assert.deepEqual(await checks(), [], "o rollback do cabeçalho tira as duas restrições");
    await db.$executeRawUnsafe(`INSERT INTO tenants (id, name, slug) VALUES ('${TENANT}'::uuid, 'Organização fictícia', 'leg-imp-f2-0005-a')`);
    await db.$executeRawUnsafe(`INSERT INTO branches (id, tenant_id, name, code) VALUES ('${IDS.branches}'::uuid, '${TENANT}'::uuid, 'Filial antiga', 'ANTIGA')`);
    await db.$executeRawUnsafe(`INSERT INTO yards (id, tenant_id, name, address, branch_id) VALUES ('${IDS.yards}'::uuid, '${TENANT}'::uuid, 'Pátio antigo', 'Rua fictícia', '${IDS.branches}'::uuid)`);
    await db.$transaction(body.map((statement) => db.$executeRawUnsafe(statement)));
  });

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  const columns = () => db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT table_name::text, data_type::text, is_nullable::text, column_default::text FROM information_schema.columns
     WHERE table_schema = 'public' AND column_name = 'term_template' AND table_name IN ('branches', 'yards') ORDER BY table_name`,
  );
  const checks = () => db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT n.nspname::text, t.relname::text, c.conname::text, c.contype::text, c.convalidated,
            pg_get_constraintdef(c.oid, false) AS definition
     FROM pg_constraint c
     JOIN pg_class t ON t.oid = c.conrelid
     JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = 'public'
       AND ((t.relname = 'branches' AND c.conname = 'branches_term_template_check')
         OR (t.relname = 'yards' AND c.conname = 'yards_term_template_check'))
     ORDER BY t.relname, c.conname`,
  );
  const valueOf = async (table: (typeof TABLES)[number]) =>
    (await db.$queryRawUnsafe<Array<{ term_template: string }>>(`SELECT term_template FROM ${table} WHERE id = '${IDS[table]}'::uuid`))[0]?.term_template;

  test("T-F2d-db-01: colunas, padrão nas linhas antigas, RLS intacta e lista fechada nas duas tabelas", async () => {
    assert.deepEqual(await columns(), TABLES.map((table) => ({
      table_name: table, data_type: "text", is_nullable: "NO", column_default: "'DEFAULT'::text",
    })));
    const rls = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
      "SELECT relname::text, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname IN ('branches', 'yards') ORDER BY relname",
    );
    assert.deepEqual(rls, TABLES.map((relname) => ({ relname, relrowsecurity: true, relforcerowsecurity: true })));

    for (const table of TABLES) {
      assert.equal(await valueOf(table), "DEFAULT", `${table}: a linha antiga nasce com o termo comum`);
      const extra = table === "branches" ? ["code", (n: string) => `'${n}'`] as const : ["address", () => "'Rua fictícia'"] as const;
      const insert = (value: string) => db.$executeRawUnsafe(
        `INSERT INTO ${table} (tenant_id, name, ${extra[0]}, term_template${table === "yards" ? ", branch_id" : ""}) VALUES ('${TENANT}'::uuid, 'Linha ${value}', ${extra[1](value)}, '${value}'${table === "yards" ? `, '${IDS.branches}'::uuid` : ""})`,
      );
      const update = (value: string) => db.$executeRawUnsafe(`UPDATE ${table} SET term_template = '${value}' WHERE id = '${IDS[table]}'::uuid`);
      for (const value of ["DEFAULT", "PRF"]) {
        assert.equal(await insert(value), 1);
        assert.equal(await update(value), 1);
        assert.equal(await valueOf(table), value);
      }
      for (const value of ["XYZ", "INVALID_E4"]) {
        for (const attempt of [insert, update]) {
          await assert.rejects(attempt(value), (error: unknown) => {
            const text = inspect(error, { depth: 8 });
            assert.match(text, /23514/, `${table} ${value}`);
            assert.match(text, new RegExp(`${table}_term_template_check`), `${table} ${value}`);
            return true;
          });
        }
        assert.equal(await valueOf(table), "PRF", `${table}: o valor anterior fica`);
      }
    }
  });

  test("T-F2d-db-04: as duas restrições têm exatamente a definição prevista", async () => {
    const got = (await checks()).map((row) => ({ ...row, definition: String(row.definition).replace(/\s+/g, " ").trim() }));
    assert.deepEqual(got, TABLES.map((table) => ({
      nspname: "public", relname: table, conname: `${table}_term_template_check`, contype: "c", convalidated: true,
      definition: "CHECK ((term_template = ANY (ARRAY['DEFAULT'::text, 'PRF'::text])))",
    })));
  });
}
