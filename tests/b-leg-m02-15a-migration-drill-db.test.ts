import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261205170000_legacy_inspection_map";
const TABLE = "legacy_inspection_maps";

const sqlPath = path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql");
const sql = readFileSync(sqlPath, "utf8").replace(/\r\n/g, "\n");

function bodyStatements(): string[] {
  return sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((s) => s.replace(/;\s*$/, "").trim())
    .filter((s) => s && !/^(BEGIN|COMMIT)$/i.test(s));
}

test(`B-LEG-M02-15a T-05 M1: drill cita a migração ${MIGRATION} e mede BEGIN/COMMIT`, () => {
  const executable = sql
    .split("\n")
    .filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;", "começa com BEGIN");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;", "termina com COMMIT");
  const stmts = bodyStatements();
  assert.ok(stmts.length >= 10, `corpo tem ${stmts.length} sentenças (mín 10)`);
});

test(`B-LEG-M02-15a T-05 M2: script contém CREATE TABLE ${TABLE}`, () => {
  assert.ok(sql.includes(`CREATE TABLE "${TABLE}"`), "CREATE TABLE presente");
});

test(`B-LEG-M02-15a T-05 M3: script contém RLS ENABLE + FORCE para ${TABLE}`, () => {
  assert.ok(sql.includes(`ALTER TABLE "${TABLE}" ENABLE ROW LEVEL SECURITY`), "RLS ENABLE presente");
  assert.ok(sql.includes(`ALTER TABLE "${TABLE}" FORCE ROW LEVEL SECURITY`), "RLS FORCE presente");
});

test(`B-LEG-M02-15a T-05 M4: script contém política de isolamento para ${TABLE}`, () => {
  assert.ok(
    sql.includes(`CREATE POLICY "${TABLE}_tenant_isolation" ON "${TABLE}"`),
    "política de isolamento presente",
  );
  assert.ok(sql.includes("app.current_tenant_id"), "usa app.current_tenant_id");
});

test(`B-LEG-M02-15a T-05 M5: FKs são tenant-first (tenant_id + target_id)`, () => {
  // FK para tenants
  assert.ok(
    sql.includes(`REFERENCES "tenants" ("id")`),
    "FK para tenants presente",
  );
  // FK composta tenant-first para historical_records
  assert.ok(
    sql.includes(`REFERENCES "historical_records" ("tenant_id", "id")`),
    "FK tenant-first para historical_records",
  );
  // FK composta tenant-first para checklist_runs
  assert.ok(
    sql.includes(`REFERENCES "checklist_runs" ("tenant_id", "id")`),
    "FK tenant-first para checklist_runs",
  );
  // FK composta tenant-first para legacy_import_batches
  assert.ok(
    sql.includes(`REFERENCES "legacy_import_batches" ("tenant_id", "id")`),
    "FK tenant-first para legacy_import_batches",
  );
});

test(`B-LEG-M02-15a T-05 M6: unique constraint tenant-first`, () => {
  assert.ok(
    sql.includes(`UNIQUE ("tenant_id", "source_system", "source_table", "source_key")`),
    "unique tenant-first (origin_key) presente",
  );
});

test(`B-LEG-M02-15a T-05 M7: CHECK constraints para epoch, vehicle_kind e direction`, () => {
  assert.ok(sql.includes(`"epoch" IN`), "CHECK de epoch presente");
  assert.ok(sql.includes(`"vehicle_kind" IN`), "CHECK de vehicle_kind presente");
  assert.ok(sql.includes(`"direction" IS NULL OR "direction" IN`), "CHECK de direction presente");
});

test(`B-LEG-M02-15a T-05 M8: sem DROP nem DELETE`, () => {
  assert.ok(!sql.includes("DROP"), "sem DROP");
  assert.ok(!/DELETE\s+(FROM|TABLE)/i.test(sql), "sem DELETE FROM/TABLE");
});

test(`B-LEG-M02-15a T-05 M9: índices tenant-first por nome`, () => {
  const mustHave = [
    `"${TABLE}_tenant_id_idx"`,
    `"${TABLE}_import_batch_id_idx"`,
    `"${TABLE}_run_id_idx"`,
    `"${TABLE}_historical_record_id_idx"`,
    `"${TABLE}_epoch_vehicle_direction_idx"`,
  ];
  for (const idx of mustHave) {
    assert.ok(sql.includes(idx), `índice ${idx} presente`);
  }
});

if (!connectionString) {
  test(`B-LEG-M02-15a T-05 · drill PostgreSQL exige DATABASE_URL`, {
    skip: "Defina DATABASE_URL para executar o drill.",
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

  test(`B-LEG-M02-15a T-05 D1: migrate deploy cria tabela ${TABLE} com RLS e políticas`, async () => {
    const crypto = await import("node:crypto");
    const { execFileSync } = await import("node:child_process");
    databaseName = `drill_m0215a_${crypto.randomUUID().replace(/-/g, "_")}`;
    admin = createPrismaClient(connectionString!);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}"`);
    const dbUrl = connectionString!.replace(/\/[^/]+$/, `/${databaseName}`);
    db = createPrismaClient(dbUrl);

    // Aplica só esta migração
    const migratePath = path.join(ROOT, "prisma", "migrations", MIGRATION);
    execFileSync("npx", ["prisma", "db", "execute", "--file", path.join(migratePath, "migration.sql")], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: dbUrl },
      stdio: "pipe",
      timeout: 30_000,
    });

    // Verifica existência da tabela
    const tables = await db.$queryRawUnsafe<{ tablename: string }[]>(
      `SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname = 'public' AND tablename = $1`,
      TABLE,
    );
    assert.equal(tables.length, 1, "tabela existe");

    // RLS
    const rls = await db.$queryRawUnsafe<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }[]>(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`,
      TABLE,
    );
    assert.equal(rls.length, 1);
    assert.equal(rls[0]!.relrowsecurity, true, "RLS enabled");
    assert.equal(rls[0]!.relforcerowsecurity, true, "RLS forced");

    // Política
    const policies = await db.$queryRawUnsafe<{ policyname: string }[]>(
      `SELECT policyname FROM pg_policies WHERE tablename = $1`,
      TABLE,
    );
    assert.ok(policies.some((p) => p.policyname === `${TABLE}_tenant_isolation`), "política de isolamento existe");

    // Índices por nome + indexdef
    const indexes = await db.$queryRawUnsafe<{ indexname: string; indexdef: string }[]>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE tablename = $1 ORDER BY indexname`,
      TABLE,
    );

    const indexNames = indexes.map((i) => i.indexname);
    for (const expected of [
      `${TABLE}_pkey`,
      `${TABLE}_origin_key`,
      `${TABLE}_tenant_id_idx`,
      `${TABLE}_import_batch_id_idx`,
      `${TABLE}_run_id_idx`,
      `${TABLE}_historical_record_id_idx`,
      `${TABLE}_epoch_vehicle_direction_idx`,
    ]) {
      assert.ok(indexNames.includes(expected), `índice ${expected} existe`);
    }

    // FK constraints
    const fks = await db.$queryRawUnsafe<{ conname: string }[]>(
      `SELECT conname FROM pg_constraint WHERE conrelid = $1::regclass AND contype = 'f' ORDER BY conname`,
      TABLE,
    );
    const fkNames = fks.map((f) => f.conname);
    for (const expected of [
      `${TABLE}_tenant_fkey`,
      `${TABLE}_historical_record_fkey`,
      `${TABLE}_run_fkey`,
      `${TABLE}_import_batch_fkey`,
    ]) {
      assert.ok(fkNames.includes(expected), `FK ${expected} existe`);
    }
  });
}
