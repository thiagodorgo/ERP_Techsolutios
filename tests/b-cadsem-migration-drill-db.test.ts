import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";

// B-CADSEM F20 — ensaio por prefixo da migração 20261228130000_jurisdiction_yards (a que pátios o convênio se
// aplica), numa base descartável só deste arquivo: desce, falha em cada prefixo sem deixar nada, sobe igual,
// mantém o convênio antigo valendo para todos os pátios e recusa o pátio de outra organização.

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261228130000_jurisdiction_yards";

const sql = () => readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");
const statementsOf = (): string[] =>
  sql()
    .split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n")
    .split(/;\s*\n/).map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));

const DOWN = ["DROP TABLE jurisdiction_profile_yards", "ALTER TABLE jurisdiction_profiles DROP COLUMN applies_to_all_yards"];

test("a migração da aplicação por pátio é transacional e só acrescenta", () => {
  const executable = sql().split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(/\b(?:DROP|RENAME|TRUNCATE|DELETE\s+FROM)\b/i.test(executable.join("\n")), false);
  assert.equal(statementsOf().length, 5, "o ensaio passa por cada sentença do arquivo real");
});

if (!connectionString) {
  test("ensaio da aplicação por pátio exige DATABASE_URL e CREATE DATABASE", { skip: "Executado no job com PostgreSQL." });
} else {
  type Db = ReturnType<typeof createPrismaClient>;
  const admin: Db = createPrismaClient(connectionString);
  const base = decodeURIComponent(new URL(connectionString).pathname.slice(1)) || "postgres";
  const database = `${base}_jyd_${randomUUID().slice(0, 8)}`.slice(0, 63);
  const target = new URL(connectionString);
  target.pathname = `/${database}`;
  let db: Db;

  before(async () => {
    assert.match(database, /^[a-z0-9_-]+$/i);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${database}" TEMPLATE template0`);
    const cli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [cli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe", timeout: 900_000 });
    db = createPrismaClient(target.toString());
  });
  after(async () => {
    await db?.$disconnect();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await admin.$disconnect();
  });

  const run = (list: readonly string[]) =>
    db.$transaction(async (tx) => { for (const statement of list) await tx.$executeRawUnsafe(statement); }, { timeout: 60_000 });

  /** Tudo que a migração cria: colunas, restrições, índices, política e as duas travas de linha. */
  const objects = async (): Promise<string[]> => {
    const rows = await db.$queryRawUnsafe<Array<{ x: string }>>(`
      SELECT 'coluna ' || c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' ' || a.attnotnull AS x
        FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
       WHERE a.attnum > 0 AND NOT a.attisdropped AND c.relkind = 'r'
         AND (c.relname = 'jurisdiction_profile_yards' OR (c.relname = 'jurisdiction_profiles' AND a.attname = 'applies_to_all_yards'))
      UNION ALL
      SELECT 'restricao ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE contype <> 'n' AND conname LIKE 'jurisdiction_profile_yards%'
      UNION ALL
      SELECT 'indice ' || indexdef FROM pg_indexes WHERE tablename = 'jurisdiction_profile_yards'
      UNION ALL
      SELECT 'politica ' || policyname || ' ' || qual || ' ' || with_check FROM pg_policies WHERE tablename = 'jurisdiction_profile_yards'
      UNION ALL
      SELECT 'rls ' || relrowsecurity || ' ' || relforcerowsecurity FROM pg_class WHERE relkind = 'r' AND relname = 'jurisdiction_profile_yards'
      ORDER BY 1`);
    return rows.map((row) => row.x);
  };

  const insertOne = async (query: string, ...values: string[]): Promise<string> =>
    (await db.$queryRawUnsafe<Array<{ id: string }>>(`${query} RETURNING id::text`, ...values))[0]!.id;
  const tenantNamed = (slug: string) => insertOne("INSERT INTO tenants (name, slug) VALUES ($1, $1)", slug);
  const yardOf = (tenantId: string) => insertOne("INSERT INTO yards (tenant_id, name, address) VALUES ($1::uuid, 'Pátio', 'Endereço')", tenantId);

  test(`${MIGRATION}: desce, falha em cada prefixo sem deixar nada, sobe igual e mantém o convênio antigo`, async () => {
    const complete = await objects();
    assert.ok(complete.includes("rls true true"), "isolamento por organização ligado e forçado");
    assert.ok(complete.some((x) => x.startsWith("politica jurisdiction_profile_yards_tenant_isolation") && x.split("app.current_tenant_id").length === 3), "a política vale para ler e para gravar");

    await run(DOWN);
    assert.deepEqual(await objects(), [], "a volta desfaz tudo");

    const tenantId = await tenantNamed(`jyd-a-${randomUUID()}`);
    const profileId = await insertOne("INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Convênio antigo', 'PUBLIC_AGREEMENT')", tenantId);

    const statements = statementsOf();
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      await assert.rejects(run([...statements.slice(0, prefix), "SELECT 1/0"]), /division by zero/);
      assert.deepEqual(await objects(), [], `prefixo ${prefix}`);
    }

    await run(statements);
    assert.deepEqual(await objects(), complete, "sobe com a mesma forma");
    const [old] = await db.$queryRawUnsafe<Array<{ all: boolean }>>('SELECT applies_to_all_yards AS "all" FROM jurisdiction_profiles WHERE id = $1::uuid', profileId);
    assert.equal(old!.all, true, "o convênio antigo continua valendo para todos os pátios");

    const link = "INSERT INTO jurisdiction_profile_yards (tenant_id, profile_id, yard_id) VALUES ($1::uuid, $2::uuid, $3::uuid)";
    await db.$executeRawUnsafe(link, tenantId, profileId, await yardOf(tenantId));
    const otherTenantId = await tenantNamed(`jyd-b-${randomUUID()}`);
    await assert.rejects(db.$executeRawUnsafe(link, tenantId, profileId, await yardOf(otherTenantId)), /jurisdiction_profile_yards_tenant_id_yard_id_fkey/);
  });
}
