BEGIN;

ALTER TABLE "price_tables"
  ADD COLUMN "branch_id" UUID;

ALTER TABLE "price_tables"
  ADD CONSTRAINT "price_tables_tenant_id_branch_id_fkey"
  FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "price_tables_tenant_id_status_branch_id_scope_vehicle_category_idx"
  ON "price_tables"("tenant_id", "status", "branch_id", "scope", "vehicle_category");

ALTER TABLE "impound_processes"
  ADD COLUMN "vehicle_category" TEXT;

COMMIT;
