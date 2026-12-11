import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const connectionString = process.env.DATABASE_URL;

// B-LEG-M09-04a · T-08 — drill por prefixo da migração 20261211000000_m09_04a_removal_call_contract. Prova contra
// o PostgreSQL VIVO que a migração foi aplicada e que as 10 colunas novas de authority_removal_requests, a coluna
// work_orders.removal_tow_type e os 2 CHECKs estruturais (state ^[A-Z]{2}$ e vehicle_quantity > 0) existem de fato.
const MIGRATION = "20261211000000_m09_04a_removal_call_contract";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_FILE = path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql");
const AUTHORITY_UNIT_FK = "authority_removal_requests_tenant_id_authority_unit_id_fkey";

function bodyStatements(): string[] {
  return readFileSync(MIGRATION_FILE, "utf8")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0 && !/^(BEGIN|COMMIT)$/i.test(statement));
}

const ROLLBACK = [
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

const EMPTY: Catalog = { columns: 0, workOrderColumn: 0, checks: {} };
const FULL: Catalog = {
  columns: 10,
  workOrderColumn: 1,
  checks: {
    authority_removal_requests_state_chk: "CHECK (((state IS NULL) OR (state ~ '^[A-Z]{2}$'::text)))",
    authority_removal_requests_vehicle_quantity_chk: "CHECK (((vehicle_quantity IS NULL) OR (vehicle_quantity > 0)))",
  },
};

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

      const fks = await client.$queryRaw<Array<{ conname: string; definition: string }>>`
        SELECT conname, pg_get_constraintdef(oid) AS definition
          FROM pg_constraint
         WHERE conrelid = 'public.authority_removal_requests'::regclass
           AND conname = ${AUTHORITY_UNIT_FK}
      `;
      assert.deepEqual(
        fks.map((row) => ({ conname: row.conname, definition: row.definition.replace(/\s+/g, " ").trim() })),
        [{
          conname: AUTHORITY_UNIT_FK,
          definition: "FOREIGN KEY (tenant_id, authority_unit_id) REFERENCES authority_units(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
        }],
        "a FK tenant-first é conferida pelo nome e pelo texto inteiro normalizado",
      );
    } finally {
      await client.$disconnect();
    }
  });

  test("T-08b cada prefixo quebrado e o rollback deixam zero resíduo", { timeout: 900_000 }, async () => {
    const client = await bootstrap(connectionString);
    try {
      await client.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`ALTER TABLE "authority_removal_requests" DROP CONSTRAINT "${AUTHORITY_UNIT_FK}"`);
        for (const sql of ROLLBACK) await tx.$executeRawUnsafe(sql);
        assert.deepEqual(await readCatalog(tx as Awaited<ReturnType<typeof bootstrap>>), EMPTY, "rollback parte de catálogo vazio");

        const statements = bodyStatements();
        assert.equal(statements.length, 4, "a migração 04a tem quatro sentenças de DDL");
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
          assert.equal(failed, true, `prefixo k=${k} recebe o erro injetado`);
          assert.deepEqual(await readCatalog(tx as Awaited<ReturnType<typeof bootstrap>>), EMPTY, `prefixo k=${k} não deixa resíduo`);
          await tx.$executeRawUnsafe(`RELEASE SAVEPOINT m0904a_prefix_${k}`);
        }

        for (const statement of statements) await tx.$executeRawUnsafe(statement);
        assert.deepEqual(await readCatalog(tx as Awaited<ReturnType<typeof bootstrap>>), FULL, "corpo completo aplica");
        for (const sql of ROLLBACK) await tx.$executeRawUnsafe(sql);
        assert.deepEqual(await readCatalog(tx as Awaited<ReturnType<typeof bootstrap>>), EMPTY, "rollback completo não deixa resíduo");

        for (const statement of statements) await tx.$executeRawUnsafe(statement);
        await tx.$executeRawUnsafe(
          `ALTER TABLE "authority_removal_requests"
             ADD CONSTRAINT "${AUTHORITY_UNIT_FK}"
             FOREIGN KEY ("tenant_id", "authority_unit_id")
             REFERENCES "authority_units"("tenant_id", "id")
             ON DELETE RESTRICT ON UPDATE CASCADE`,
        );
      }, { timeout: 900_000 });
    } finally {
      await client.$disconnect();
    }
  });
}

async function bootstrap(connection: string) {
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  return createPrismaClient(connection);
}
