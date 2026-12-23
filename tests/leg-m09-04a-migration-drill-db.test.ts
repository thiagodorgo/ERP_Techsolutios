import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const connectionString = process.env.DATABASE_URL;

// B-LEG-M09-04a · T-08 — drill por prefixo da migração 20261211000000_m09_04a_removal_call_contract. Prova contra
// o PostgreSQL VIVO que a migração foi aplicada e que as 10 colunas novas de authority_removal_requests, a coluna
// work_orders.removal_tow_type e os 2 CHECKs estruturais (state ^[A-Z]{2}$ e vehicle_quantity > 0) existem de fato.
const MIGRATION = "20261211000000_m09_04a_removal_call_contract";
const AUTHORITY_UNIT_FK_MIGRATION = "20261211190000_m09_04a_authority_unit_fk";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_FILE = path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql");
const AUTHORITY_UNIT_FK_MIGRATION_FILE = path.join(
  ROOT,
  "prisma",
  "migrations",
  AUTHORITY_UNIT_FK_MIGRATION,
  "migration.sql",
);
const AUTHORITY_UNIT_FK = "authority_removal_requests_tenant_id_authority_unit_id_fkey";

function bodyStatements(file: string): string[] {
  return readFileSync(file, "utf8")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0 && !/^(BEGIN|COMMIT)$/i.test(statement));
}

function documentedRollback(file: string): string {
  const match = readFileSync(file, "utf8").match(/^-- Rollback:\s*(.+);\s*$/m);
  assert.ok(match, `a migração ${path.basename(path.dirname(file))} documenta o rollback`);
  return match[1];
}

const FIRST_MIGRATION_ROLLBACK = [
  'ALTER TABLE "work_orders" DROP COLUMN "removal_tow_type"',
  'ALTER TABLE "authority_removal_requests" DROP CONSTRAINT "authority_removal_requests_vehicle_quantity_chk"',
  'ALTER TABLE "authority_removal_requests" DROP CONSTRAINT "authority_removal_requests_state_chk"',
  `ALTER TABLE "authority_removal_requests"
    DROP COLUMN "authority_unit_id",
    DROP COLUMN "vehicle_detail",
    DROP COLUMN "vehicle_quantity",
    DROP COLUMN "longitude",
    DROP COLUMN "latitude",
    DROP COLUMN "address",
    DROP COLUMN "state",
    DROP COLUMN "city",
    DROP COLUMN "occurrence_type",
    DROP COLUMN "tow_type"`,
] as const;

type Catalog = {
  readonly columns: number;
  readonly workOrderColumn: number;
  readonly checks: Record<string, string>;
};

type DataSnapshot = {
  readonly requests: string;
  readonly workOrders: string;
};

async function readCatalog(client: Awaited<ReturnType<typeof bootstrap>>): Promise<Catalog> {
  const [counts] = await client.$queryRaw<Array<{ columns: number; workOrderColumn: number }>>`
    SELECT
      (SELECT count(*)::int FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'authority_removal_requests'
          AND column_name IN ('tow_type','occurrence_type','city','state','address','latitude','longitude','vehicle_quantity','vehicle_detail','authority_unit_id')) AS columns,
      (SELECT count(*)::int FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'work_orders' AND column_name = 'removal_tow_type') AS "workOrderColumn"
  `;
  const checks = await client.$queryRaw<Array<{ conname: string; definition: string }>>`
    SELECT conname, pg_get_constraintdef(oid) AS definition
      FROM pg_constraint
     WHERE conrelid = 'public.authority_removal_requests'::regclass
       AND conname IN ('authority_removal_requests_state_chk','authority_removal_requests_vehicle_quantity_chk')
     ORDER BY conname
  `;
  return {
    columns: counts!.columns,
    workOrderColumn: counts!.workOrderColumn,
    checks: Object.fromEntries(checks.map((row) => [row.conname, row.definition.replace(/\s+/g, " ").trim()])),
  };
}

async function readAuthorityUnitFk(client: Awaited<ReturnType<typeof bootstrap>>) {
  const rows = await client.$queryRaw<Array<{ conname: string; definition: string }>>`
    SELECT conname, pg_get_constraintdef(oid) AS definition
      FROM pg_constraint
     WHERE conrelid = 'public.authority_removal_requests'::regclass
       AND conname = ${AUTHORITY_UNIT_FK}
  `;
  return rows.map((row) => ({
    conname: row.conname,
    definition: row.definition.replace(/\s+/g, " ").trim(),
  }));
}

async function readDataSnapshot(client: Awaited<ReturnType<typeof bootstrap>>): Promise<DataSnapshot> {
  const [requests] = await client.$queryRaw<Array<{ snapshot: string }>>`
    SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY id), '[]'::jsonb)::text AS snapshot
      FROM (
        SELECT id, tow_type, occurrence_type, city, state, address, latitude, longitude,
               vehicle_quantity, vehicle_detail, authority_unit_id
          FROM authority_removal_requests
      ) AS s
  `;
  const [workOrders] = await client.$queryRaw<Array<{ snapshot: string }>>`
    SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY id), '[]'::jsonb)::text AS snapshot
      FROM (SELECT id, removal_tow_type FROM work_orders) AS s
  `;
  return { requests: requests!.snapshot, workOrders: workOrders!.snapshot };
}

const EMPTY: Catalog = { columns: 0, workOrderColumn: 0, checks: {} };
const FULL: Catalog = {
  columns: 10,
  workOrderColumn: 1,
  checks: {
    authority_removal_requests_state_chk: "CHECK (((state IS NULL) OR (state ~ '^[A-Z]{2}$'::text)))",
    authority_removal_requests_vehicle_quantity_chk: "CHECK (((vehicle_quantity IS NULL) OR (vehicle_quantity > 0)))",
  },
};
const FULL_AUTHORITY_UNIT_FK = [{
  conname: AUTHORITY_UNIT_FK,
  definition: "FOREIGN KEY (tenant_id, authority_unit_id) REFERENCES authority_units(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
}];

class DrillRollback extends Error {}

async function withOwnDatabase<T>(run: (client: Awaited<ReturnType<typeof bootstrap>>) => Promise<T>): Promise<T> {
  assert.ok(connectionString);
  const source = new URL(connectionString);
  const sourceName = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
  const safeSourceName = sourceName.toLowerCase().replace(/[^a-z0-9_]/g, "_");
  const databaseName = `${safeSourceName}_m0904a_${randomUUID().replaceAll("-", "").slice(0, 10)}`.slice(0, 63);
  assert.match(databaseName, /^[a-z0-9_]+$/, "o nome da base própria é seguro para o identificador SQL");

  const admin = await bootstrap(connectionString);
  const target = new URL(connectionString);
  target.pathname = `/${databaseName}`;
  let client: Awaited<ReturnType<typeof bootstrap>> | undefined;
  let created = false;
  try {
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    created = true;
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: target.toString() },
      stdio: "pipe",
      timeout: 600_000,
    });
    client = await bootstrap(target.toString());
    const [database] = await client.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    assert.equal(database?.name, databaseName, "o drill conecta na base própria criada para esta execução");
    assert.notEqual(database?.name, sourceName, "o drill nunca executa DDL na base compartilhada de DATABASE_URL");
    return await run(client);
  } finally {
    await client?.$disconnect();
    if (created) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin.$disconnect();
  }
}

if (!connectionString) {
  test("leg-m09-04a drill de migração exige DATABASE_URL e banco migrado", {
    skip: "Defina DATABASE_URL, aplique as migrations e rode contra o PostgreSQL.",
  });
} else {
  process.env.LOG_LEVEL = "silent";

  test("T-08a migração 04a aplicada com colunas e CHECKs pelo nome e texto inteiro", async () => {
    const client = await bootstrap(connectionString);
    try {
      const applied = await client.$queryRaw<Array<{ migration_name: string; finished_at: Date | null }>>`
        SELECT migration_name, finished_at FROM _prisma_migrations WHERE migration_name = ${MIGRATION}
      `;
      assert.equal(applied.length, 1, "a migração 04a foi aplicada (1 linha em _prisma_migrations)");
      assert.ok(applied[0].finished_at, "migração 04a finalizada (finished_at não nulo)");
      const appliedAuthorityUnitFk = await client.$queryRaw<Array<{ migration_name: string; finished_at: Date | null }>>`
        SELECT migration_name, finished_at FROM _prisma_migrations WHERE migration_name = ${AUTHORITY_UNIT_FK_MIGRATION}
      `;
      assert.equal(appliedAuthorityUnitFk.length, 1, "a segunda migração 04a foi aplicada");
      assert.ok(appliedAuthorityUnitFk[0].finished_at, "segunda migração 04a finalizada");

      const columns = await client.$queryRaw<Array<{ column_name: string; data_type: string; numeric_precision: number | null; numeric_scale: number | null }>>`
        SELECT column_name, data_type, numeric_precision, numeric_scale
          FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'authority_removal_requests'
           AND column_name IN ('tow_type','occurrence_type','city','state','address','latitude','longitude','vehicle_quantity','vehicle_detail','authority_unit_id')
         ORDER BY column_name
      `;
      assert.equal(columns.length, 10, "as 10 colunas novas de authority_removal_requests existem");
      const column = new Map(columns.map((row) => [row.column_name, row] as const));
      for (const name of ["tow_type", "occurrence_type", "city", "state", "address"]) {
        assert.equal(column.get(name)?.data_type, "text", `${name} é TEXT`);
      }
      assert.equal(column.get("latitude")?.data_type, "numeric");
      assert.equal(Number(column.get("latitude")?.numeric_precision), 10);
      assert.equal(Number(column.get("latitude")?.numeric_scale), 7);
      assert.equal(column.get("longitude")?.data_type, "numeric");
      assert.equal(Number(column.get("longitude")?.numeric_precision), 10);
      assert.equal(Number(column.get("longitude")?.numeric_scale), 7);
      assert.equal(column.get("vehicle_quantity")?.data_type, "integer");
      assert.equal(column.get("vehicle_detail")?.data_type, "jsonb");
      assert.equal(column.get("authority_unit_id")?.data_type, "uuid");

      const workOrderColumn = await client.$queryRaw<Array<{ column_name: string; data_type: string }>>`
        SELECT column_name, data_type FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'work_orders' AND column_name = 'removal_tow_type'
      `;
      assert.equal(workOrderColumn.length, 1, "work_orders.removal_tow_type existe");
      assert.equal(workOrderColumn[0].data_type, "text");

      const checks = await client.$queryRaw<Array<{ conname: string; definition: string }>>`
        SELECT conname, pg_get_constraintdef(oid) AS definition
          FROM pg_constraint
         WHERE conrelid = 'public.authority_removal_requests'::regclass
           AND conname IN ('authority_removal_requests_state_chk','authority_removal_requests_vehicle_quantity_chk')
         ORDER BY conname
      `;
      assert.equal(checks.length, 2, "os 2 CHECKs estruturais da 04a existem");
      const check = new Map(checks.map((row) => [row.conname, row.definition] as const));
      assert.deepEqual(
        Object.fromEntries([...check].map(([name, definition]) => [name, definition.replace(/\s+/g, " ").trim()])),
        FULL.checks,
        "os CHECKs são conferidos pelo nome e pelo texto inteiro normalizado",
      );

      assert.deepEqual(
        await readAuthorityUnitFk(client),
        FULL_AUTHORITY_UNIT_FK,
        "a FK tenant-first é conferida pelo nome e pelo texto inteiro normalizado",
      );
    } finally {
      await client.$disconnect();
    }
  });

  test("T-08b drills das duas migrações revertem em base própria sem alterar DATABASE_URL", { timeout: 900_000 }, async () => {
    await withOwnDatabase(async (client) => {
      const beforeCatalog = await readCatalog(client);
      const beforeFk = await readAuthorityUnitFk(client);
      const beforeData = await readDataSnapshot(client);
      assert.deepEqual(beforeCatalog, FULL, "a base começa com as 11 colunas da primeira migração");
      assert.deepEqual(beforeFk, FULL_AUTHORITY_UNIT_FK, "a base começa com a FK da segunda migração");

      let rolledBack = false;
      try {
        await client.$transaction(async (tx) => {
          const drill = tx as Awaited<ReturnType<typeof bootstrap>>;
          await tx.$executeRawUnsafe(`ALTER TABLE "authority_removal_requests" DROP CONSTRAINT "${AUTHORITY_UNIT_FK}"`);
          for (const sql of FIRST_MIGRATION_ROLLBACK) await tx.$executeRawUnsafe(sql);
          assert.deepEqual(await readCatalog(drill), EMPTY, "rollback parte de catálogo vazio");

          const statements = bodyStatements(MIGRATION_FILE);
          assert.equal(statements.length, 4, "a primeira migração 04a tem quatro sentenças de DDL");
          for (let k = 1; k <= statements.length; k += 1) {
            await tx.$executeRawUnsafe(`SAVEPOINT m0904a_prefix_${k}`);
            let failed = false;
            try {
              for (const statement of statements.slice(0, k)) await tx.$executeRawUnsafe(statement);
              await tx.$executeRawUnsafe("SELECT 1/0");
            } catch {
              failed = true;
              await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT m0904a_prefix_${k}`);
            }
            assert.equal(failed, true, `prefixo da primeira migração k=${k} recebe o erro injetado`);
            assert.deepEqual(await readCatalog(drill), EMPTY, `prefixo da primeira migração k=${k} não deixa resíduo`);
            await tx.$executeRawUnsafe(`RELEASE SAVEPOINT m0904a_prefix_${k}`);
          }

          for (const statement of statements) await tx.$executeRawUnsafe(statement);
          assert.deepEqual(await readCatalog(drill), FULL, "só a primeira migração aplicada cria as 11 colunas");
          assert.deepEqual(await readAuthorityUnitFk(drill), [], "só a primeira migração aplicada ainda não cria a FK");

          const fkStatements = bodyStatements(AUTHORITY_UNIT_FK_MIGRATION_FILE);
          assert.equal(fkStatements.length, 1, "a segunda migração 04a tem uma sentença de DDL");
          await tx.$executeRawUnsafe("SAVEPOINT m0904a_fk_prefix_1");
          let fkPrefixFailed = false;
          try {
            await tx.$executeRawUnsafe(fkStatements[0]);
            await tx.$executeRawUnsafe("SELECT 1/0");
          } catch {
            fkPrefixFailed = true;
            await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT m0904a_fk_prefix_1");
          }
          assert.equal(fkPrefixFailed, true, "prefixo da segunda migração recebe o erro injetado");
          assert.deepEqual(await readAuthorityUnitFk(drill), [], "prefixo da segunda migração não deixa FK");
          await tx.$executeRawUnsafe("RELEASE SAVEPOINT m0904a_fk_prefix_1");

          await tx.$executeRawUnsafe(fkStatements[0]);
          assert.deepEqual(await readAuthorityUnitFk(drill), FULL_AUTHORITY_UNIT_FK, "as duas migrações aplicadas criam a FK inteira");
          const fkRollback = documentedRollback(AUTHORITY_UNIT_FK_MIGRATION_FILE);
          assert.equal(
            fkRollback,
            `ALTER TABLE "authority_removal_requests" DROP CONSTRAINT "${AUTHORITY_UNIT_FK}"`,
            "o rollback comentado da segunda migração nomeia exatamente a FK",
          );
          await tx.$executeRawUnsafe(fkRollback);
          assert.deepEqual(await readAuthorityUnitFk(drill), [], "rollback comentado da segunda migração remove a FK");

          throw new DrillRollback("o drill inteiro sempre reverte");
        }, { timeout: 900_000 });
      } catch (error) {
        assert.ok(error instanceof DrillRollback, "a transação termina somente pelo rollback intencional do drill");
        rolledBack = true;
      }
      assert.equal(rolledBack, true, "o drill reverte a transação externa");
      assert.deepEqual(await readCatalog(client), beforeCatalog, "as 11 colunas permanecem após o drill");
      assert.deepEqual(await readAuthorityUnitFk(client), beforeFk, "a FK permanece após o drill");
      assert.deepEqual(await readDataSnapshot(client), beforeData, "os dados das 11 colunas permanecem após o drill");
    });
  });
}

async function bootstrap(connection: string) {
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  return createPrismaClient(connection);
}
