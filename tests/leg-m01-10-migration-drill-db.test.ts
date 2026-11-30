import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { prisma } from "../src/database/prisma.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M01-10 — drill da migração 20261130000000_b_leg_m01_10_yard_fiscal_and_price_sheet.
// Prova, contra o banco aplicado: as colunas novas de "yards" existem; as duas tabelas novas
// existem com RLS FORCE e política por organização; os índices únicos existem; e a migração não
// traz GRANT (concessões vêm de scripts/db-runtime-role.sh).
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261130000000_b_leg_m01_10_yard_fiscal_and_price_sheet";

const migrationSql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

const YARD_COLUMNS = [
  "document", "legal_name", "trade_name", "city_ibge_code", "street", "address_number",
  "address_complement", "address_neighborhood", "address_city", "address_state", "zip_code",
  "phone", "email", "manager_name", "manager_document", "police_station_id", "financial_account_id",
  "bank_code", "bank_agency", "bank_agency_digit", "bank_account", "bank_account_digit",
  "bank_account_type", "latitude", "longitude",
];

if (!connectionString) {
  test("B-LEG-M01-10 · drill exige DATABASE_URL", {
    skip: "Defina DATABASE_URL para executar o drill da migração.",
  });
} else {
  test(`${MIGRATION}: colunas de yards, tabelas novas, RLS FORCE, índices únicos e zero GRANT`, async () => {
    assert.equal(/GRANT/i.test(migrationSql), false, "a migração não traz GRANT");

    const columnArrayLiteral = YARD_COLUMNS.map((name) => `'${name}'`).join(", ");
    const missing = (await prisma.$queryRawUnsafe(`
      SELECT unnest(ARRAY[${columnArrayLiteral}]::text[]) AS col
      EXCEPT
      SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'yards'
    `)) as Array<{ col: string }>;
    assert.deepEqual(missing.map((m) => m.col), [], "todas as colunas novas de yards existem");

    const catalog = (await prisma.$queryRawUnsafe(`
      SELECT
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname IN ('yard_price_sheets','yard_price_sheet_items')) AS tables,
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname IN ('yard_price_sheets','yard_price_sheet_items')
            AND c.relrowsecurity AND c.relforcerowsecurity) AS forced,
        (SELECT count(*)::int FROM pg_policies
          WHERE tablename IN ('yard_price_sheets','yard_price_sheet_items')
            AND qual LIKE '%app.current_tenant_id%' AND with_check LIKE '%app.current_tenant_id%') AS policies,
        (SELECT count(*)::int FROM pg_indexes
          WHERE tablename IN ('yard_price_sheets','yard_price_sheet_items')
            AND indexname IN ('yard_price_sheets_tenant_id_yard_id_vehicle_category_key',
                              'yard_price_sheet_items_tenant_id_yard_price_sheet_id_name_key')) AS uniques
    `)) as Array<{ tables: number; forced: number; policies: number; uniques: number }>;

    assert.deepEqual(catalog[0], { tables: 2, forced: 2, policies: 2, uniques: 2 });
  });
}