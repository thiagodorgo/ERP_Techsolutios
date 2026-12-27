import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261130000000_add_charge_catalog_terms";

function bodyStatements(): string[] {
  return readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8")
    .replace(/\r\n/g, "\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

if (!connectionString) {
  test("B-LEG-M03-02: drill da migração dos termos de cobrança exige DATABASE_URL", {
    skip: `Defina DATABASE_URL para executar o drill ${MIGRATION}.`,
  });
} else {
  const db = createPrismaClient(connectionString);
  test.after(async () => db.$disconnect());

  test("B-LEG-M03-02: catálogo migrado tem tipos, restrições e RLS preservado", async () => {
    const columns = (await db.$queryRawUnsafe(`
      SELECT table_name AS "tableName", column_name AS "columnName", data_type AS "dataType",
             numeric_precision AS "precision", numeric_scale AS "scale"
      FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND ((table_name = 'service_catalog' AND column_name IN ('free_allowance', 'quantity_cap'))
         OR (table_name = 'tariffs' AND column_name = 'billing_mode'))
      ORDER BY table_name, column_name
    `)) as Array<{ tableName: string; columnName: string; dataType: string; precision: number | null; scale: number | null }>;
    assert.deepEqual(columns, [
      { tableName: "service_catalog", columnName: "free_allowance", dataType: "numeric", precision: 20, scale: 6 },
      { tableName: "service_catalog", columnName: "quantity_cap", dataType: "numeric", precision: 20, scale: 6 },
      { tableName: "tariffs", columnName: "billing_mode", dataType: "text", precision: null, scale: null },
    ]);

    const checks = (await db.$queryRawUnsafe(`
      SELECT conname AS name
      FROM pg_constraint
      WHERE connamespace = current_schema()::regnamespace AND conname IN (
        'service_catalog_free_allowance_nonnegative',
        'service_catalog_quantity_cap_nonnegative',
        'tariffs_billing_mode_allowed'
      )
      ORDER BY conname
    `)) as Array<{ name: string }>;
    assert.deepEqual(checks.map((row) => row.name), [
      "service_catalog_free_allowance_nonnegative",
      "service_catalog_quantity_cap_nonnegative",
      "tariffs_billing_mode_allowed",
    ]);

    const rls = (await db.$queryRawUnsafe(`
      SELECT relname AS name, relrowsecurity AS enabled, relforcerowsecurity AS forced
      FROM pg_class
      WHERE relnamespace = current_schema()::regnamespace AND relname IN ('service_catalog', 'tariffs')
      ORDER BY relname
    `)) as Array<{ name: string; enabled: boolean; forced: boolean }>;
    assert.deepEqual(rls, [
      { name: "service_catalog", enabled: true, forced: true },
      { name: "tariffs", enabled: true, forced: true },
    ]);
  });

  test("B-LEG-M03-02: todo prefixo quebrado da migração reverte integralmente", async () => {
    const statements = bodyStatements();
    assert.equal(statements.length, 4, "o drill acompanha as quatro sentenças DDL da migração");

    const drillStatements = statements.map((statement) =>
      statement
        .replaceAll('"service_catalog"', '"m03_service_catalog_drill"')
        .replaceAll('"tariffs"', '"m03_tariffs_drill"'),
    );

    for (let prefix = 1; prefix <= drillStatements.length; prefix += 1) {
      await assert.rejects(
        db.$transaction(async (tx) => {
          await tx.$executeRawUnsafe('CREATE TEMP TABLE "m03_service_catalog_drill" ()');
          await tx.$executeRawUnsafe('CREATE TEMP TABLE "m03_tariffs_drill" ()');
          for (const statement of drillStatements.slice(0, prefix)) {
            await tx.$executeRawUnsafe(statement);
          }
          await tx.$executeRawUnsafe(`SELECT * FROM m03_prefix_failure_${prefix}`);
        }),
      );
    }

    await assert.rejects(
      db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('CREATE TEMP TABLE "m03_service_catalog_drill" ()');
        await tx.$executeRawUnsafe('CREATE TEMP TABLE "m03_tariffs_drill" ()');
        for (const statement of drillStatements) await tx.$executeRawUnsafe(statement);
        const [{ count }] = (await tx.$queryRawUnsafe(`
          SELECT count(*)::int AS count
          FROM information_schema.columns
          WHERE table_name IN ('m03_service_catalog_drill', 'm03_tariffs_drill')
            AND column_name IN ('free_allowance', 'quantity_cap', 'billing_mode')
        `)) as Array<{ count: number }>;
        assert.equal(count, 3, "o corpo completo cria as três colunas no arnês");
        throw new Error("rollback-control");
      }),
      /rollback-control/,
    );
  });
}
