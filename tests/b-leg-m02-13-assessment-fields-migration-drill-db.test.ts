import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

// B-LEG-M02-13a (T-A01) — drill da migração `20261214100000_add_intake_inspection_assessment_fields` em BASE
// PRÓPRIA. A migração acrescenta 6 colunas OPCIONAIS (NULL, sem backfill) à tabela já existente
// `impound_intake_inspections`. Molde: tests/leg-m02-10b-intake-inspection-versions-migration-drill-db.test.ts.
//
//   T-A01a (estático) · transacional BEGIN/COMMIT, aditiva (só ADD COLUMN IF NOT EXISTS na tabela do bloco),
//                       sem DDL destrutiva, carimbo depois da migração anterior, runbook `-- ROLLBACK` com 6 linhas.
//   T-A01b (deploy real) · cria as 6 colunas com o tipo certo, todas NULLable, sem tocar as colunas antigas.
//   T-A01c (idempotência + dado) · re-aplicar o corpo converge (ADD COLUMN IF NOT EXISTS) e preserva o dado
//                       antigo byte a byte, com as 6 colunas NULAS na linha anterior ao bloco.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261214100000_add_intake_inspection_assessment_fields";
const MIGRATION = path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql");
const TABLE = "impound_intake_inspections";
const MIGRACAO_ANTERIOR = "20261213130000_add_m12_geographic_issue_codes";
const NEW_COLUMNS = ["door_count", "manufacture_year", "plate_condition", "fuel_type", "fuel_quantity", "has_key"] as const;

const migrationSql = (): string => readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");

/** Sentenças executáveis (sem comentários), sem BEGIN/COMMIT; o corpo só tem ADD COLUMN simples. */
function bodyStatements(): string[] {
  const executable = migrationSql()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
  return executable
    .split(";")
    .map((statement) => statement.trim())
    .filter(Boolean)
    .filter((statement) => !/^(BEGIN|COMMIT)$/i.test(statement));
}

/** O runbook de descida mora no rodapé `-- ROLLBACK`, uma sentença por linha comentada. */
function rollbackStatements(): string[] {
  const lines = migrationSql().split("\n");
  const start = lines.findIndex((line) => /^-- ROLLBACK/.test(line));
  assert.ok(start >= 0, "a migração traz o runbook `-- ROLLBACK`");
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("--")) continue;
    if (/^--\s*(DROP|ALTER)/.test(line)) body.push(line.replace(/^--\s?/, "").replace(/;\s*$/, "").trim());
  }
  return body.filter(Boolean);
}

test("T-A01a (estático): migração transacional, aditiva, só ADD COLUMN na tabela do bloco, com runbook de descida", () => {
  const sql = migrationSql();
  assert.match(sql, /^BEGIN;/m, "transação explícita abre");
  assert.match(sql, /^COMMIT;/m, "transação explícita fecha");
  assert.match(MIGRATION_NAME, /^\d{14}_add_intake_inspection_assessment_fields$/, "carimbo UTC de 14 dígitos + nome do bloco");
  assert.ok(MIGRATION_NAME.slice(0, 14) > MIGRACAO_ANTERIOR.slice(0, 14), `o carimbo vem depois de ${MIGRACAO_ANTERIOR}`);

  const statements = bodyStatements();
  assert.equal(statements.length, 6, "exatamente 6 sentenças de DDL (uma por coluna)");
  for (const column of NEW_COLUMNS) {
    assert.ok(
      statements.some((statement) => new RegExp(`^ALTER TABLE "${TABLE}" ADD COLUMN IF NOT EXISTS "${column}"`, "i").test(statement)),
      `há um ADD COLUMN IF NOT EXISTS para ${column}`,
    );
  }
  for (const statement of statements) {
    assert.match(statement, new RegExp(`^ALTER TABLE "${TABLE}" ADD COLUMN IF NOT EXISTS "`, "i"), `sentença fora da forma aditiva: ${statement.slice(0, 70)}`);
    assert.doesNotMatch(statement, /\b(DROP|TRUNCATE|DELETE|UPDATE|INSERT|NOT NULL|DEFAULT)\b/i, `forma não aditiva/forçando valor: ${statement.slice(0, 70)}`);
  }
  assert.equal(rollbackStatements().length, 6, "o runbook de descida tem uma linha por coluna");
});

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("drill da migração da ficha de avaliação exige DATABASE_URL e permissão de CREATE DATABASE", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  let createdDatabase: string | undefined;
  let admin: any;
  let db: any;

  const prismaCli = (): string => createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");

  type ColumnInfo = { column_name: string; data_type: string; is_nullable: string };

  async function newColumns(): Promise<ColumnInfo[]> {
    return (await db.$queryRawUnsafe(
      `SELECT column_name, data_type, is_nullable FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = $1 AND column_name = ANY($2::text[]) ORDER BY column_name`,
      TABLE,
      [...NEW_COLUMNS],
    )) as ColumnInfo[];
  }

  async function digest(): Promise<string> {
    const rows = (await db.$queryRawUnsafe(
      `SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t.id), '')) AS h FROM (
         SELECT p.id, row_to_json(p)::text AS t FROM impound_processes p
         UNION ALL
         SELECT i.id, row_to_json(i)::text AS t FROM impound_intake_inspections i
       ) t`,
    )) as Array<{ h: string }>;
    return rows[0]!.h;
  }

  after(async () => {
    await db?.$disconnect();
    if (admin && createdDatabase) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${createdDatabase}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("T-A01b: deploy real cria as 6 colunas com o tipo certo, todas NULLable", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const baseName = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    const name = `${baseName}_drill_${randomUUID().replace(/-/g, "").slice(0, 10)}`.slice(0, 63);
    assert.match(name, /^[a-z0-9_]+$/, `nome de base derivado inseguro: ${name}`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0`);
    createdDatabase = name;
    const target = new URL(connectionString!);
    target.pathname = `/${name}`;
    execFileSync(process.execPath, [prismaCli(), "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe" });
    db = createPrismaClient(target.toString());

    const applied = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL AND rolled_back_at IS NULL`,
      MIGRATION_NAME,
    )) as Array<{ n: number }>;
    assert.equal(applied[0]?.n, 1, "a migração foi aplicada pelo deploy");

    const columns = await newColumns();
    assert.deepEqual(
      columns,
      [
        { column_name: "door_count", data_type: "integer", is_nullable: "YES" },
        { column_name: "fuel_quantity", data_type: "numeric", is_nullable: "YES" },
        { column_name: "fuel_type", data_type: "text", is_nullable: "YES" },
        { column_name: "has_key", data_type: "boolean", is_nullable: "YES" },
        { column_name: "manufacture_year", data_type: "integer", is_nullable: "YES" },
        { column_name: "plate_condition", data_type: "text", is_nullable: "YES" },
      ],
      "as 6 colunas novas, com tipo e nullabilidade",
    );
  });

  test("T-A01c: re-aplicar o corpo converge (idempotente) e preserva o dado antigo, com as 6 colunas NULAS", async () => {
    assert.ok(db, "depende do T-A01b");
    // Semeia o mundo anterior ao bloco (processo + vistoria concluída SEM a ficha) e tira a impressão digital.
    const slug = `m0213a-drill-${randomUUID().slice(0, 8)}`;
    const [tenant] = (await db.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text AS id`, slug)) as Array<{ id: string }>;
    const [perfil] = (await db.$queryRawUnsafe(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Perfil do drill', 'PUBLIC_AGREEMENT') RETURNING id::text AS id`,
      tenant!.id,
    )) as Array<{ id: string }>;
    const [processo] = (await db.$queryRawUnsafe(
      `INSERT INTO impound_processes (tenant_id, profile_id, vehicle_plate, origin_authority, status, entered_at)
       VALUES ($1::uuid, $2::uuid, 'DRL1313', 'Orgao de transito', 'ACTIVE_CUSTODY', now() - interval '3 days') RETURNING id::text AS id`,
      tenant!.id,
      perfil!.id,
    )) as Array<{ id: string }>;
    await db.$executeRawUnsafe(
      `INSERT INTO impound_intake_inspections (tenant_id, process_id, inspected_at, bodywork_state, observations, signature_status, completed_at, completed_by)
       VALUES ($1::uuid, $2::uuid, now() - interval '3 days', 'Lataria antiga', 'Laudo antigo', 'SIGNED', now() - interval '3 days', $3::uuid)`,
      tenant!.id,
      processo!.id,
      randomUUID(),
    );
    const antes = await digest();

    // Idempotência: o corpo re-aplica sem erro (ADD COLUMN IF NOT EXISTS) e converge.
    await db.$transaction(bodyStatements().map((sql: string) => db.$executeRawUnsafe(sql)));
    assert.equal((await newColumns()).length, 6, "as 6 colunas seguem presentes depois da re-aplicação");
    assert.equal(await digest(), antes, "a re-aplicação não toca o dado antigo um byte");

    const [linha] = (await db.$queryRawUnsafe(
      `SELECT door_count, manufacture_year, plate_condition, fuel_type, fuel_quantity, has_key
         FROM impound_intake_inspections WHERE process_id = $1::uuid`,
      processo!.id,
    )) as Array<Record<string, unknown>>;
    assert.deepEqual(linha, { door_count: null, manufacture_year: null, plate_condition: null, fuel_type: null, fuel_quantity: null, has_key: null }, "a linha anterior ao bloco nasce com a ficha NULA (sem backfill)");
  });
}
