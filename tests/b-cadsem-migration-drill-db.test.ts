import "dotenv/config";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";

test("migrações F24a trocam índices e o retorno restaura as definições anteriores", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório para o drill");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const rollback = new Error("rollback do drill temporário");
  try {
    await assert.rejects(db.$transaction(async tx => {
      await tx.$executeRawUnsafe("SET LOCAL search_path TO pg_temp");
      await tx.$executeRawUnsafe("CREATE TEMP TABLE vehicle_types (tenant_id uuid, name text, is_active boolean)");
      await tx.$executeRawUnsafe('CREATE UNIQUE INDEX "vehicle_types_tenant_id_name_key" ON vehicle_types (tenant_id, name)');
      await tx.$executeRawUnsafe("CREATE TEMP TABLE official_authority_seals (tenant_id uuid, branch_id uuid, authority_unit_id uuid, status text)");
      await tx.$executeRawUnsafe('CREATE UNIQUE INDEX "official_authority_seals_tenant_branch_authority_key" ON official_authority_seals (tenant_id, branch_id, authority_unit_id)');
      await tx.$executeRawUnsafe("CREATE TEMP TABLE holiday_dates (tenant_id uuid, scope text, month integer, day integer, is_active boolean)");
      await tx.$executeRawUnsafe('CREATE UNIQUE INDEX "holiday_dates_tenant_month_day_key" ON holiday_dates (tenant_id, month, day) WHERE tenant_id IS NOT NULL');
      await tx.$executeRawUnsafe('CREATE UNIQUE INDEX "holiday_dates_global_month_day_key" ON holiday_dates (month, day) WHERE tenant_id IS NULL');
      for (const folder of ["20261229240000_vehicle_type_active_unique", "20261229241000_seal_role", "20261229242000_holiday_active_unique"]) {
        const sql = readFileSync(new URL(`../prisma/migrations/${folder}/migration.sql`, import.meta.url), "utf8");
        for (const statement of sql.split(";").map(x => x.trim()).filter(x => x && x !== "BEGIN" && x !== "COMMIT")) await tx.$executeRawUnsafe(statement);
      }
      async function definition(name: string) {
        const rows = await tx.$queryRaw<Array<{ definition: string | null }>>`SELECT pg_get_indexdef(to_regclass(${'pg_temp.' + name})) AS definition`;
        return rows[0]?.definition?.replace(/pg_temp_\d+/g, "pg_temp");
      }
      assert.equal(await definition("vehicle_types_tenant_name_active_unique"), "CREATE UNIQUE INDEX vehicle_types_tenant_name_active_unique ON pg_temp.vehicle_types USING btree (tenant_id, name) WHERE is_active");
      assert.equal(await definition("official_authority_seals_active_role_key"), "CREATE UNIQUE INDEX official_authority_seals_active_role_key ON pg_temp.official_authority_seals USING btree (tenant_id, branch_id, authority_unit_id, role_title) WHERE (status = 'ACTIVE'::text)");
      assert.equal(await definition("holiday_dates_tenant_scope_month_day_active_key"), "CREATE UNIQUE INDEX holiday_dates_tenant_scope_month_day_active_key ON pg_temp.holiday_dates USING btree (tenant_id, scope, month, day) WHERE (is_active AND (tenant_id IS NOT NULL))");
      assert.equal(await definition("holiday_dates_global_scope_month_day_active_key"), "CREATE UNIQUE INDEX holiday_dates_global_scope_month_day_active_key ON pg_temp.holiday_dates USING btree (scope, month, day) WHERE (is_active AND (tenant_id IS NULL))");
      await tx.$executeRawUnsafe('DROP INDEX "vehicle_types_tenant_name_active_unique"');
      await tx.$executeRawUnsafe('CREATE UNIQUE INDEX "vehicle_types_tenant_id_name_key" ON vehicle_types (tenant_id, name)');
      await tx.$executeRawUnsafe('DROP INDEX "official_authority_seals_active_role_key"');
      await tx.$executeRawUnsafe('CREATE UNIQUE INDEX "official_authority_seals_tenant_branch_authority_key" ON official_authority_seals (tenant_id, branch_id, authority_unit_id)');
      await tx.$executeRawUnsafe('DROP INDEX "holiday_dates_tenant_scope_month_day_active_key"');
      await tx.$executeRawUnsafe('CREATE UNIQUE INDEX "holiday_dates_tenant_month_day_key" ON holiday_dates (tenant_id, month, day) WHERE tenant_id IS NOT NULL');
      await tx.$executeRawUnsafe('DROP INDEX "holiday_dates_global_scope_month_day_active_key"');
      await tx.$executeRawUnsafe('CREATE UNIQUE INDEX "holiday_dates_global_month_day_key" ON holiday_dates (month, day) WHERE tenant_id IS NULL');
      assert.equal(await definition("holiday_dates_global_month_day_key"), "CREATE UNIQUE INDEX holiday_dates_global_month_day_key ON pg_temp.holiday_dates USING btree (month, day) WHERE (tenant_id IS NULL)");
      assert.equal(await definition("vehicle_types_tenant_id_name_key"), "CREATE UNIQUE INDEX vehicle_types_tenant_id_name_key ON pg_temp.vehicle_types USING btree (tenant_id, name)");
      assert.equal(await definition("official_authority_seals_tenant_branch_authority_key"), "CREATE UNIQUE INDEX official_authority_seals_tenant_branch_authority_key ON pg_temp.official_authority_seals USING btree (tenant_id, branch_id, authority_unit_id)");
      assert.equal(await definition("holiday_dates_tenant_month_day_key"), "CREATE UNIQUE INDEX holiday_dates_tenant_month_day_key ON pg_temp.holiday_dates USING btree (tenant_id, month, day) WHERE (tenant_id IS NOT NULL)");
      throw rollback;
    }), error => error === rollback);
  } finally { await db.$disconnect(); }
});
