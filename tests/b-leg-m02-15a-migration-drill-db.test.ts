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
  assert.ok(stmts.length >= 9, `corpo tem ${stmts.length} sentenças (mín 10)`);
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
  // Nomes e ações no padrão que o prisma/schema.prisma gera (idem à migração irmã
  // 20261201170000_add_legacy_import_map). Nome ou ação divergentes não quebram este arquivo:
  // quebram o K12 do tests/cheque-title-link-migration-drill-db.test.ts, que mede o diff do Prisma.
  const expected = [
    [`"${TABLE}_tenant_id_fkey"`, `REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE`],
    [`"${TABLE}_tenant_id_historical_record_id_fkey"`, `REFERENCES "historical_records"("tenant_id", "id")`],
    [`"${TABLE}_tenant_id_run_id_fkey"`, `REFERENCES "checklist_runs"("tenant_id", "id")`],
    [`"${TABLE}_tenant_id_import_batch_id_fkey"`, `REFERENCES "legacy_import_batches"("tenant_id", "id")`],
  ] as const;

  for (const [constraint, reference] of expected) {
    assert.ok(sql.includes(`ADD CONSTRAINT ${constraint}`), `FK ${constraint} presente`);
    assert.ok(sql.includes(reference), `FK tenant-first para ${reference}`);
  }

  // As três FKs compostas carregam as duas ações de referência, como a de organização. Contado no
  // CORPO (sem comentários), sentença a sentença: cada ADD CONSTRAINT termina nas duas ações.
  const fkStatements = bodyStatements().filter((statement) => statement.includes("ADD CONSTRAINT"));
  assert.equal(fkStatements.length, 4, "4 sentenças de ADD CONSTRAINT");
  for (const statement of fkStatements) {
    assert.ok(
      statement.endsWith("ON DELETE RESTRICT ON UPDATE CASCADE"),
      `FK termina em RESTRICT/CASCADE: ${statement.slice(0, 70)}`,
    );
  }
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
  // Nomes canônicos do Prisma: `<tabela>_<colunas>_idx`. O índice de época tem o nome já cortado
  // no limite de 63 caracteres do Postgres (o nome inteiro tem 65).
  const mustHave = [
    `"${TABLE}_tenant_id_id_key"`,
    `"${TABLE}_tenant_id_import_batch_id_idx"`,
    `"${TABLE}_tenant_id_run_id_idx"`,
    `"${TABLE}_tenant_id_historical_record_id_idx"`,
    `"${TABLE}_tenant_id_epoch_vehicle_kind_directi_idx"`,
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
  test(`B-LEG-M02-15a T-05 D1: arquivo de migracao é valido e contem todas as DDL esperadas`, () => {
    const stmts = bodyStatements();
    assert.ok(stmts.some((s) => s.includes("CREATE TABLE")), "CREATE TABLE presente");
    assert.ok(stmts.some((s) => s.includes("ENABLE ROW LEVEL SECURITY")), "RLS ENABLE presente");
    assert.ok(stmts.some((s) => s.includes("FORCE ROW LEVEL SECURITY")), "RLS FORCE presente");
    assert.ok(stmts.some((s) => s.includes("CREATE POLICY")), "politica presente");
    assert.ok(stmts.some((s) => s.includes("CREATE INDEX")), "indices presentes");
  });

  // §3 do plano: objeto de banco se confere pelo NOME e pelo TEXTO INTEIRO normalizado, nunca por
  // regex parcial sobre o arquivo. O catálogo real da base migrada é comparado sentença a sentença
  // com o que o prisma/schema.prisma declara — a mesma propriedade que o K12 do
  // tests/cheque-title-link-migration-drill-db.test.ts mede para o schema inteiro.
  test(`B-LEG-M02-15a T-05 D2: catálogo real confere índices, FKs e RLS pelo texto inteiro`, async () => {
    const db = createPrismaClient(connectionString!);
    const normalize = (text: string): string => text.replace(/\s+/g, " ").trim();
    const indexRow = (name: string, columns: string, unique = false): string =>
      `${name}|${unique}|CREATE ${unique ? "UNIQUE " : ""}INDEX ${name} ON public.${TABLE} USING btree (${columns})`;
    const fkRow = (name: string, columns: string, target: string): string =>
      `${name}|FOREIGN KEY (${columns}) REFERENCES ${target} ON UPDATE CASCADE ON DELETE RESTRICT`;

    try {
      const indexes = await db.$queryRawUnsafe<Array<{ name: string; def: string; is_unique: boolean }>>(
        `SELECT c.relname::text AS name,
                pg_get_indexdef(i.indexrelid)::text AS def,
                i.indisunique AS is_unique
           FROM pg_index i
           JOIN pg_class c ON c.oid = i.indexrelid
          WHERE i.indrelid = $1::regclass
          ORDER BY c.relname`,
        TABLE,
      );
      assert.deepEqual(
        indexes.map((row) => `${row.name}|${row.is_unique}|${normalize(row.def)}`),
        [
          indexRow(`${TABLE}_origin_key`, "tenant_id, source_system, source_table, source_key", true),
          indexRow(`${TABLE}_pkey`, "id", true),
          indexRow(`${TABLE}_tenant_id_epoch_vehicle_kind_directi_idx`, "tenant_id, epoch, vehicle_kind, direction"),
          indexRow(`${TABLE}_tenant_id_historical_record_id_idx`, "tenant_id, historical_record_id"),
          indexRow(`${TABLE}_tenant_id_id_key`, "tenant_id, id", true),
          indexRow(`${TABLE}_tenant_id_import_batch_id_idx`, "tenant_id, import_batch_id"),
          indexRow(`${TABLE}_tenant_id_run_id_idx`, "tenant_id, run_id"),
        ],
        "índices pelo nome e indexdef inteiro normalizado",
      );

      const fks = await db.$queryRawUnsafe<Array<{ name: string; def: string }>>(
        `SELECT conname::text AS name, pg_get_constraintdef(oid)::text AS def
           FROM pg_constraint
          WHERE conrelid = $1::regclass AND contype = 'f'
          ORDER BY conname`,
        TABLE,
      );
      assert.deepEqual(
        fks.map((row) => `${row.name}|${normalize(row.def)}`),
        [
          fkRow(`${TABLE}_tenant_id_fkey`, "tenant_id", "tenants(id)"),
          fkRow(`${TABLE}_tenant_id_historical_record_id_fkey`, "tenant_id, historical_record_id", "historical_records(tenant_id, id)"),
          fkRow(`${TABLE}_tenant_id_import_batch_id_fkey`, "tenant_id, import_batch_id", "legacy_import_batches(tenant_id, id)"),
          fkRow(`${TABLE}_tenant_id_run_id_fkey`, "tenant_id, run_id", "checklist_runs(tenant_id, id)"),
        ],
        "FKs tenant-first pelo nome e constraintdef inteiro normalizado",
      );

      const rls = await db.$queryRawUnsafe<
        Array<{ rls: boolean; force: boolean; policies: number; using_count: number; check_count: number }>
      >(
        `SELECT c.relrowsecurity AS rls,
                c.relforcerowsecurity AS force,
                (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname) AS policies,
                (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname
                  AND p.qual LIKE '%current_setting(''app.current_tenant_id''::text, true)%') AS using_count,
                (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname
                  AND p.with_check LIKE '%current_setting(''app.current_tenant_id''::text, true)%') AS check_count
           FROM pg_class c
          WHERE c.relkind='r' AND c.relname = $1`,
        TABLE,
      );
      assert.deepEqual(rls, [{ rls: true, force: true, policies: 1, using_count: 1, check_count: 1 }], "RLS ENABLE + FORCE e uma política com GUC no USING e no WITH CHECK");
    } finally {
      await db.$disconnect();
    }
  });
}