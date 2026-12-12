-- B-LEG-M09-04a — contrato completo do chamado de remoção (E-204, fluxo 024). Colunas NOVAS em
-- "authority_removal_requests" (tow_type, occurrence_type, city, state, address, latitude, longitude,
-- vehicle_quantity, vehicle_detail, authority_unit_id) e "work_orders"."removal_tow_type". Aditiva/up-only:
-- nenhuma coluna, dado, CHECK ou índice existente é alterado; os CHECKs novos só podam valor NOVO.
-- Coordenada vira Decimal(10,7) (deixa de ser colapsada em texto — A-02). state e vehicle_quantity têm CHECK
-- estrutural; o teto 1..20 de vehicle_quantity é validado na aplicação (o CHECK do banco prova só > 0).
-- Rollback (ordem inversa): DROP das constraints e das colunas criadas por esta fatia.

BEGIN;

ALTER TABLE "authority_removal_requests"
  ADD COLUMN "tow_type" TEXT,
  ADD COLUMN "occurrence_type" TEXT,
  ADD COLUMN "city" TEXT,
  ADD COLUMN "state" TEXT,
  ADD COLUMN "address" TEXT,
  ADD COLUMN "latitude" DECIMAL(10,7),
  ADD COLUMN "longitude" DECIMAL(10,7),
  ADD COLUMN "vehicle_quantity" INTEGER,
  ADD COLUMN "vehicle_detail" JSONB,
  ADD COLUMN "authority_unit_id" UUID;

ALTER TABLE "authority_removal_requests"
  ADD CONSTRAINT "authority_removal_requests_state_chk"
  CHECK ("state" IS NULL OR "state" ~ '^[A-Z]{2}$');

ALTER TABLE "authority_removal_requests"
  ADD CONSTRAINT "authority_removal_requests_vehicle_quantity_chk"
  CHECK ("vehicle_quantity" IS NULL OR "vehicle_quantity" > 0);

ALTER TABLE "work_orders"
  ADD COLUMN "removal_tow_type" TEXT;

COMMIT;