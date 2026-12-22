-- B-LEG-M01-06a — transportador autorizado e campos da liberação (aditivo em impound_releases).
-- Todas as 13 colunas novas são NULLABLE e sem backfill: nenhuma linha existente é alterada.
-- Sem DROP/DELETE e sem DDL não transacional; a migração inteira roda em BEGIN/COMMIT (§C4,
-- D-MIGRACAO-COM-TRANSACAO-EXPLICITA) e qualquer falha de DDL reverte tudo.
-- RLS: impound_releases já tem ENABLE+FORCE+policy (Ω5P PR-10a); as colunas novas moram na mesma
-- linha — nenhuma policy nova.
-- §2.8: carrier_plate, recipient_phone e o endereço são dados de domínio — nunca em payload da
-- cadeia hash, log, metadado de auditoria ou resposta de erro.
-- Rollback:
--   DROP INDEX IF EXISTS "impound_releases_tenant_id_carrier_vehicle_id_idx";
--   ALTER TABLE "impound_releases" DROP CONSTRAINT "impound_releases_tenant_id_carrier_vehicle_id_fkey";
--   ALTER TABLE "impound_releases" DROP CONSTRAINT "impound_releases_carrier_plate_ck";
--   ALTER TABLE "impound_releases" DROP CONSTRAINT "impound_releases_carrier_plate_format_ck";
--   ALTER TABLE "impound_releases" DROP CONSTRAINT "impound_releases_transport_mode_ck";
--   ALTER TABLE "impound_releases" DROP COLUMN "recipient_state", DROP COLUMN "recipient_city",
--     DROP COLUMN "recipient_neighborhood", DROP COLUMN "recipient_complement",
--     DROP COLUMN "recipient_number", DROP COLUMN "recipient_street",
--     DROP COLUMN "recipient_postal_code", DROP COLUMN "recipient_phone",
--     DROP COLUMN "release_date_informed", DROP COLUMN "carrier_authorized_until",
--     DROP COLUMN "carrier_vehicle_id", DROP COLUMN "carrier_plate", DROP COLUMN "transport_mode";
BEGIN;

ALTER TABLE "impound_releases"
  ADD COLUMN "transport_mode" TEXT,
  ADD COLUMN "carrier_plate" VARCHAR(7),
  ADD COLUMN "carrier_vehicle_id" UUID,
  ADD COLUMN "carrier_authorized_until" TIMESTAMPTZ,
  ADD COLUMN "release_date_informed" DATE,
  ADD COLUMN "recipient_phone" VARCHAR(20),
  ADD COLUMN "recipient_postal_code" VARCHAR(9),
  ADD COLUMN "recipient_street" VARCHAR(120),
  ADD COLUMN "recipient_number" VARCHAR(20),
  ADD COLUMN "recipient_complement" VARCHAR(60),
  ADD COLUMN "recipient_neighborhood" VARCHAR(80),
  ADD COLUMN "recipient_city" VARCHAR(80),
  ADD COLUMN "recipient_state" VARCHAR(2);

-- Índice do par da FK composta (estilo da casa: TowDriver.usual_vehicle e m09_04a authority_unit
-- declaram @@index([tenant_id, <fk>]); o campo de relação do Prisma o exige). Transacional.
CREATE INDEX "impound_releases_tenant_id_carrier_vehicle_id_idx"
  ON "impound_releases" ("tenant_id", "carrier_vehicle_id");

-- Enum validado na APP; o CHECK prende o predicado no banco (padrão da casa — a mutação M2 ataca
-- o predicado, não a existência da constraint).
ALTER TABLE "impound_releases"
  ADD CONSTRAINT "impound_releases_transport_mode_ck"
  CHECK ("transport_mode" IS NULL OR "transport_mode" IN ('CONVENIADO', 'THIRD_PARTY'));

-- Placa normalizada: 7 alfanuméricos maiúsculos, sem hífen (paridade salvaVeicAutorizado.php:14 e
-- parsePlate do B-LEG-M09/#759).
ALTER TABLE "impound_releases"
  ADD CONSTRAINT "impound_releases_carrier_plate_format_ck"
  CHECK ("carrier_plate" IS NULL OR "carrier_plate" ~ '^[A-Z0-9]{7}$');

-- Transporte por terceiro exige placa (regra do bloco, M01.md linha 326).
ALTER TABLE "impound_releases"
  ADD CONSTRAINT "impound_releases_carrier_plate_ck"
  CHECK ("transport_mode" IS NULL OR "transport_mode" <> 'THIRD_PARTY' OR "carrier_plate" IS NOT NULL);

-- Retrato da autorização USADA, gravado no consume. FK composta tenant-first (I9); o índice único
-- provider_vehicles_tenant_id_id_key já existe (@@unique([tenant_id, id]) do model ProviderVehicle).
ALTER TABLE "impound_releases"
  ADD CONSTRAINT "impound_releases_tenant_id_carrier_vehicle_id_fkey"
  FOREIGN KEY ("tenant_id", "carrier_vehicle_id")
  REFERENCES "provider_vehicles" ("tenant_id", "id")
  ON DELETE RESTRICT
  ON UPDATE CASCADE;

COMMIT;
