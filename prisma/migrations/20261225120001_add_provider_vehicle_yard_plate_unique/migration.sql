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

-- Com RLS forçado, um papel sem BYPASSRLS não enxerga as linhas: o UPDATE acima marca zero e o índice recusa a
-- placa repetida. O índice é o mesmo; só a mensagem passa a dizer o motivo (a transação inteira volta).
DO $$
BEGIN
  CREATE UNIQUE INDEX "provider_vehicles_tenant_id_plate_uniq"
    ON "provider_vehicles"("tenant_id", "plate")
    WHERE "plate_duplicate_exempt" = false;
EXCEPTION WHEN unique_violation THEN
  IF row_security_active('provider_vehicles') THEN
    RAISE EXCEPTION 'provider_vehicles: placa repetida ficou sem marca de isencao porque o RLS forcado escondeu as linhas do papel que roda a migracao. Rode o migrate com um papel com BYPASSRLS (ou superusuario). Nada foi gravado.';
  END IF;
  RAISE;
END $$;

CREATE INDEX "provider_vehicles_tenant_id_yard_id_idx" ON "provider_vehicles"("tenant_id", "yard_id");

ALTER TABLE "provider_vehicles" ADD CONSTRAINT "provider_vehicles_tenant_id_yard_id_fkey"
  FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Volta (manual, se precisar desfazer; o pátio gravado nos reboques se perde):
--   BEGIN;
--   ALTER TABLE "provider_vehicles" DROP CONSTRAINT "provider_vehicles_tenant_id_yard_id_fkey";
--   DROP INDEX "provider_vehicles_tenant_id_yard_id_idx";
--   DROP INDEX "provider_vehicles_tenant_id_plate_uniq";
--   ALTER TABLE "provider_vehicles" DROP COLUMN "plate_duplicate_exempt";
--   ALTER TABLE "provider_vehicles" DROP COLUMN "yard_id";
--   COMMIT;

COMMIT;
