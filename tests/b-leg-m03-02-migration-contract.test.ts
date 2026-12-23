import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const migrationPath = new URL(
  "../prisma/migrations/20261130000000_add_charge_catalog_terms/migration.sql",
  import.meta.url,
);

test("B-LEG-M03-02: migração aditiva é transacional e preserva os limites do bloco", async () => {
  const sql = await readFile(migrationPath, "utf8");

  assert.match(sql, /^BEGIN;/m);
  assert.match(sql, /^COMMIT;/m);
  assert.match(sql, /ADD COLUMN "free_allowance" DECIMAL\(20,6\)/);
  assert.match(sql, /ADD COLUMN "quantity_cap" DECIMAL\(20,6\)/);
  assert.match(sql, /ADD COLUMN "billing_mode" TEXT/);
  assert.match(sql, /service_catalog_free_allowance_nonnegative/);
  assert.match(sql, /service_catalog_quantity_cap_nonnegative/);
  assert.match(sql, /tariffs_billing_mode_allowed/);
  assert.doesNotMatch(sql, /patio_id|vehicle_type_id/i);
});
