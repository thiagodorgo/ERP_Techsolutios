-- B-LEG-M01-03 — tipo editável e documento de remoção no processo de custódia.
-- A FK composta impede vínculo cruzado entre organizações; todos os índices começam por tenant_id.
-- A tabela existente já possui RLS ENABLE+FORCE, preservada por esta alteração aditiva.

BEGIN;

ALTER TABLE "impound_processes"
  ADD COLUMN "vehicle_type_id" UUID,
  ADD COLUMN "removal_document_number" TEXT;

CREATE INDEX "impound_processes_tenant_id_vehicle_type_id_idx"
  ON "impound_processes"("tenant_id", "vehicle_type_id");

CREATE INDEX "impound_processes_tenant_id_removal_document_number_idx"
  ON "impound_processes"("tenant_id", "removal_document_number");

ALTER TABLE "impound_processes"
  ADD CONSTRAINT "impound_processes_tenant_id_vehicle_type_id_fkey"
  FOREIGN KEY ("tenant_id", "vehicle_type_id")
  REFERENCES "vehicle_types"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
