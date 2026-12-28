// B-SEG-FINANCEIRO-CARIMBO · T-CB-09 (CA-08) — drill da migração `20261225200000_financial_yard_stamps`:
// up em base própria, down em transação única, atomicidade por prefixo, RLS ENABLE+FORCE nas duas tabelas.
// Aplica, falha em qualquer ponto sem deixar resto, e volta.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const M = "20261225200000_financial_yard_stamps";
const TABLES = ["financial_yard_stamp_batches", "financial_yard_stamp_items"] as const;
const migrationPath = (name: string): string => path.join(ROOT, "prisma", "migrations", name, "migration.sql");
const migrationSql = (name: string): string => readFileSync(migrationPath(name), "utf8").replace(/\r\n/g, "\n");

function bodyStatements(name: string = M): string[] {
  return migrationSql(name)
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

function downStatements(name: string = M): string[] {
  const lines = migrationSql(name).split("\n");
  const start = lines.findIndex((line) => line.startsWith("-- down"));
  assert.ok(start >= 0, `${name} contém o runbook down`);
  return lines
    .slice(start + 1)
    .filter((line) => /^--\s{3}(ALTER|DROP|DELETE)/.test(line))
    .map((line) => line.replace(/^--\s{3}/, "").replace(/;\s*$/, ""));
}

function inClause(): string {
  return TABLES.map((table) => `'${table}'`).join(", ");
}

async function catalog(db: any): Promise<{ tables: number; forced: number; policies: number }> {
  const rows = (await db.$queryRawUnsafe(
    `SELECT
      (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname IN (${inClause()})) AS tables,
      (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname IN (${inClause()}) AND c.relrowsecurity AND c.relforcerowsecurity) AS forced,
      (SELECT count(*)::int FROM pg_policies WHERE tablename IN (${inClause()})
        AND qual LIKE '%app.current_tenant_id%' AND with_check LIKE '%app.current_tenant_id%') AS policies`,
  )) as Array<{ tables: number; forced: number; policies: number }>;
  return rows[0]!;
}

if (!connectionString) {
  test("B-SEG-FINANCEIRO-CARIMBO · drill da migração", {
    skip: "Defina DATABASE_URL para executar o drill da migração.",
  });
} else {
  let admin: any;
  let db: any;
  let databaseName: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    }
    await admin?.$disconnect();
  });

  test("T-CB-09 sobe: as duas tabelas, o índice parcial de applied único e RLS ENABLE+FORCE", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_carimbo_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString!);
    target.pathname = `/${databaseName}`;
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: target.toString() },
      stdio: "pipe",
    });
    db = createPrismaClient(target.toString());
    const applied = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL`,
      M,
    )) as Array<{ n: number }>;
    assert.equal(applied[0]!.n, 1);
    assert.deepEqual(await catalog(db), { tables: 2, forced: 2, policies: 2 });
    const partial = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM pg_indexes WHERE tablename = 'financial_yard_stamp_items' AND indexname = 'financial_yard_stamp_items_tenant_type_record_applied_key'`,
    )) as Array<{ n: number }>;
    assert.equal(partial[0]!.n, 1, "índice parcial um registro aplicado uma vez");
  });

  test("T-MOTIVO-03 · migração aditiva, reversível e atômica após cada prefixo", async () => {
    assert.ok(db, "depende do deploy");
    const migration = "20270108033100_financial_yard_stamp_manual_reason";
    const indexName = "financial_yard_stamp_batches_draft_action_key";
    const readColumns = () => db.$queryRaw`
      SELECT column_name, is_nullable, data_type FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'financial_yard_stamp_batches'
        AND column_name IN ('manual_reason', 'client_action_id', 'draft_receipt')
      ORDER BY column_name
    `;
    const readIndex = () => db.$queryRaw`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'financial_yard_stamp_batches' AND indexname = ${indexName}
    `;
    const assertUp = async () => {
      assert.deepEqual(await readColumns(), [
        { column_name: "client_action_id", is_nullable: "YES", data_type: "character varying" },
        { column_name: "draft_receipt", is_nullable: "YES", data_type: "jsonb" },
        { column_name: "manual_reason", is_nullable: "YES", data_type: "text" },
      ]);
      assert.deepEqual(await readIndex(), [{
        indexdef: "CREATE UNIQUE INDEX financial_yard_stamp_batches_draft_action_key ON public.financial_yard_stamp_batches USING btree (tenant_id, created_by, client_action_id) WHERE ((client_action_id IS NOT NULL) AND (created_by IS NOT NULL))",
      }]);
    };
    await assertUp();
    const statements = bodyStatements(migration);
    assert.equal(statements.length, 2);
    const down = downStatements(migration);
    assert.equal(down.length, 2);
    await db.$transaction(down.map((sql) => db.$executeRawUnsafe(sql)));
    for (let k = 1; k <= statements.length; k += 1) {
      const prefix = statements.slice(0, k).map((sql) => db.$executeRawUnsafe(sql));
      await assert.rejects(db.$transaction([...prefix, db.$queryRaw`SELECT 1 / 0`]), /division by zero/i);
      assert.deepEqual(await readColumns(), [], `colunas após prefixo ${k}`);
      assert.deepEqual(await readIndex(), [], `índice após prefixo ${k}`);
    }
    await db.$transaction(statements.map((sql) => db.$executeRawUnsafe(sql)));
    await assertUp();
    assert.deepEqual(await catalog(db), { tables: 2, forced: 2, policies: 2 });
  });

  test("T-CB-09 volta: down em transação única e re-up converge", async () => {
    assert.ok(db, "depende do deploy");
    const down = downStatements();
    assert.equal(down.length, 4, "runbook down tem dois DROP de política e dois de tabela");
    await db.$transaction(down.map((sql: string) => db.$executeRawUnsafe(sql)));
    assert.deepEqual(await catalog(db), { tables: 0, forced: 0, policies: 0 });
    const sentinel = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'tenants' AND c.relkind = 'r'`,
    )) as Array<{ n: number }>;
    assert.equal(sentinel[0]!.n, 1, "tabela anterior ao bloco permanece");
    const statements = bodyStatements();
    await db.$transaction(statements.map((sql) => db.$executeRawUnsafe(sql)));
    assert.deepEqual(await catalog(db), { tables: 2, forced: 2, policies: 2 });
  });

  test("T-CB-09 toda falha no meio deixa a base sem resto", async () => {
    assert.ok(db, "depende do deploy");
    await db.$transaction(downStatements().map((sql: string) => db.$executeRawUnsafe(sql)));
    const statements = bodyStatements();
    assert.ok(statements.length >= 10, "migração tem uma sequência material de DDL");
    for (let k = 1; k <= statements.length; k += 1) {
      const broken = [...statements.slice(0, k), `SELECT * FROM carimbo_prefix_failure_${k}`];
      await assert.rejects(db.$transaction(broken.map((sql: string) => db.$executeRawUnsafe(sql))));
      assert.deepEqual(await catalog(db), { tables: 0, forced: 0, policies: 0 }, `prefixo k=${k} não deixa resíduo`);
    }
  });
}