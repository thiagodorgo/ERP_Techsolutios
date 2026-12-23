-- B-LEG-M09-01 — empresa do legado vira filial: vínculo opcional, tenant-first e aditivo
-- para equipamentos e motoristas de prestadores já existentes.
BEGIN;

ALTER TABLE "provider_vehicles" ADD COLUMN "branch_id" UUID;
ALTER TABLE "tow_drivers" ADD COLUMN "branch_id" UUID;

CREATE INDEX "provider_vehicles_tenant_id_branch_id_idx"
  ON "provider_vehicles"("tenant_id", "branch_id");
CREATE INDEX "tow_drivers_tenant_id_branch_id_idx"
  ON "tow_drivers"("tenant_id", "branch_id");

ALTER TABLE "provider_vehicles"
  ADD CONSTRAINT "provider_vehicles_tenant_id_branch_id_fkey"
  FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "tow_drivers"
  ADD CONSTRAINT "tow_drivers_tenant_id_branch_id_fkey"
  FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
