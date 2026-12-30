-- B-LEG-M09-06 (G-CAMPOS) — prestador, guincheiro e credencial da autoridade no processo; marca, modelo e
-- placa do reboque no equipamento do prestador. SOMENTE ADITIVO: colunas nulas, nada removido nem alterado.
BEGIN;

ALTER TABLE "impound_processes"
  ADD COLUMN "supplier_id" UUID,
  ADD COLUMN "tow_driver_id" UUID,
  ADD COLUMN "authority_credential_id" UUID;

ALTER TABLE "impound_processes"
  ADD CONSTRAINT "impound_processes_tenant_id_supplier_id_fkey"
  FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "impound_processes"
  ADD CONSTRAINT "impound_processes_tenant_id_tow_driver_id_fkey"
  FOREIGN KEY ("tenant_id", "tow_driver_id") REFERENCES "tow_drivers"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "impound_processes"
  ADD CONSTRAINT "impound_processes_tenant_id_authority_credential_id_fkey"
  FOREIGN KEY ("tenant_id", "authority_credential_id") REFERENCES "authority_credentials"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "impound_processes_tenant_id_supplier_id_idx"
  ON "impound_processes"("tenant_id", "supplier_id");

CREATE INDEX "impound_processes_tenant_id_tow_driver_id_idx"
  ON "impound_processes"("tenant_id", "tow_driver_id");

CREATE INDEX "impound_processes_tenant_id_authority_credential_id_idx"
  ON "impound_processes"("tenant_id", "authority_credential_id");

ALTER TABLE "provider_vehicles"
  ADD COLUMN "brand" TEXT,
  ADD COLUMN "model" TEXT,
  ADD COLUMN "trailer_plate" TEXT;

ALTER TABLE "provider_vehicles"
  ADD CONSTRAINT "provider_vehicles_trailer_plate_chk"
  CHECK ("trailer_plate" IS NULL OR "trailer_plate" ~ '^[A-Z0-9]{5,8}$');

COMMIT;
