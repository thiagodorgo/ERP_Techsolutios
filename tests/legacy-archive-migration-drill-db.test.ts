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
const MIGRATION = "20261201000000_add_legacy_archive";
const TABLES = ["historical_records", "historical_attachments", "historical_links"] as const;

const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(
  /\r\n/g,
  "\n",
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

test("B-LEG-M14-02 M1: o drill cita a migração e mede BEGIN/COMMIT com corpo não vazio", () => {
  const executable = sql
    .split("\n")
    .filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.ok(bodyStatements().length >= 20, "o drill precisa exercitar cada prefixo do arquivo real");
});

if (!connectionString) {
  test("B-LEG-M14-02 · drill PostgreSQL exige DATABASE_URL e CREATE DATABASE", {
    skip: `Defina DATABASE_URL para executar o drill ${MIGRATION}.`,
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

  test("B-LEG-M14-02 M2: migrate deploy cria três tabelas com RLS forçado, políticas, índices e FKs", async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_legacy_archive_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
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

    const rows = await catalog(db);
    assert.equal(rows.length, 3);
    for (const row of rows) {
      assert.equal(row.rls, true, `${row.table}: RLS ENABLE`);
      assert.equal(row.force, true, `${row.table}: RLS FORCE`);
      assert.equal(row.policies, 1, `${row.table}: uma política`);
      assert.equal(row.using_count, 1, `${row.table}: USING com GUC`);
      assert.equal(row.check_count, 1, `${row.table}: WITH CHECK com GUC`);
      assert.ok(row.indexes >= 4, `${row.table}: índices tenant-first`);
      assert.ok(row.fks >= 1, `${row.table}: FK de organização`);
    }
  });

  test("B-LEG-M14-02 M3: falha depois de qualquer prefixo reverte as três tabelas sem resíduo", async () => {
    assert.ok(db, "depende do deploy de M2");
    // O deploy integral inclui os blocos M14-04/M14-06/M11 posteriores, que referenciam estas tabelas.
    // A base é exclusiva do drill: removemos explicitamente os dependentes conhecidos para isolar
    // o prefixo M14-02 sem usar CASCADE (que esconderia dependência nova).
    // B-GRV-LEGADO-IDEMPOTENCIA: a lease tenant-scoped referencia o lote; sai nominalmente, antes do lote.
    // As tabelas de virada F10b e M14-11 F1 dependem do lote e saem primeiro.
    await db.$executeRawUnsafe('DROP TABLE "legacy_cutover_states", "legacy_cutover_events"');
    // B-CONCILIACAO-MIGRADOR: as versões anteriores referenciam o registro histórico e o lote; saem antes dos dois.
    await db.$executeRawUnsafe('DROP TABLE "historical_record_versions"');
    await db.$executeRawUnsafe(
      'DROP TABLE "legacy_m02_media_counters", "legacy_media_uploads", "legacy_import_tenant_leases", "legacy_inspection_maps", "legacy_reconciliation_results", "legacy_import_issues", "legacy_user_reconciliations", "legacy_record_maps", "legacy_import_batches", "historical_links", "historical_attachments", "historical_records"',
    );
    assert.deepEqual(await catalog(db), []);

    const statements = bodyStatements();
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      const broken = [...statements.slice(0, prefix), `SELECT * FROM legacy_archive_prefix_failure_${prefix}`];
      await assert.rejects(
        db.$transaction(broken.map((statement) => db!.$executeRawUnsafe(statement)), { timeout: 600_000, maxWait: 30_000 }),
      );
      assert.deepEqual(await catalog(db), [], `prefixo ${prefix} deixou objeto aplicado`);
    }

    await db.$transaction(statements.map((statement) => db!.$executeRawUnsafe(statement)), { timeout: 600_000, maxWait: 30_000 });
    assert.equal((await catalog(db)).length, 3, "o corpo íntegro recria as três tabelas");
  });
}

type CatalogRow = {
  table: string;
  rls: boolean;
  force: boolean;
  policies: number;
  using_count: number;
  check_count: number;
  indexes: number;
  fks: number;
};

async function catalog(client: ReturnType<typeof createPrismaClient>): Promise<CatalogRow[]> {
  return client.$queryRawUnsafe<CatalogRow[]>(
    `SELECT c.relname::text AS table,
            c.relrowsecurity AS rls,
            c.relforcerowsecurity AS force,
            (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policies,
            (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname
              AND p.qual LIKE '%current_setting(''app.current_tenant_id''::text, true)%') AS using_count,
            (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname
              AND p.with_check LIKE '%current_setting(''app.current_tenant_id''::text, true)%') AS check_count,
            (SELECT count(*)::int FROM pg_index i WHERE i.indrelid = c.oid) AS indexes,
            (SELECT count(*)::int FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype = 'f') AS fks
       FROM pg_class c
      WHERE c.relkind = 'r' AND c.relname = ANY($1::text[])
      ORDER BY c.relname`,
    [...TABLES],
  );
}
