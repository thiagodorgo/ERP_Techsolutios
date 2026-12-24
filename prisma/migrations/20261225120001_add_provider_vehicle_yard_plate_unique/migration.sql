BEGIN;

ALTER TABLE "provider_vehicles" ADD COLUMN "yard_id" UUID;
ALTER TABLE "provider_vehicles" ADD COLUMN "plate_duplicate_exempt" BOOLEAN NOT NULL DEFAULT false;

-- Placa repetida já gravada (mesma organização): marca como ISENTA, não apaga nada. A trava nova
-- (índice único parcial) cobre só as linhas NOVAS (plate_duplicate_exempt = false).
UPDATE "provider_vehicles" p
SET "plate_duplicate_exempt" = true
WHERE EXISTS (
  SELECT 1 FROM "provider_vehicles" q
  WHERE q."tenant_id" = p."tenant_id" AND q."plate" = p."plate" AND q."id" <> p."id"
);

CREATE UNIQUE INDEX "provider_vehicles_tenant_id_plate_uniq"
  ON "provider_vehicles"("tenant_id", "plate")
  WHERE "plate_duplicate_exempt" = false;

CREATE INDEX "provider_vehicles_tenant_id_yard_id_idx" ON "provider_vehicles"("tenant_id", "yard_id");

ALTER TABLE "provider_vehicles" ADD CONSTRAINT "provider_vehicles_tenant_id_yard_id_fkey"
  FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
