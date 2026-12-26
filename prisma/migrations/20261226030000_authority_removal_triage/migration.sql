-- Triagem do pedido da autoridade — o pedido entra sempre, mesmo sem placa, pátio ou serviço, e a empresa completa antes
-- de aceitar. Só acrescenta colunas vazias e afrouxa a obrigação da placa; nenhuma linha antiga muda.
--
-- VOLTA (não executada pelo deploy; rodar à mão, nesta ordem, dentro de uma transação):
--   ALTER TABLE "authority_removal_requests" DROP CONSTRAINT "authority_removal_requests_merged_chk";
--   ALTER TABLE "authority_removal_requests" DROP CONSTRAINT "authority_removal_requests_tenant_id_triaged_by_fkey";
--   ALTER TABLE "authority_removal_requests" DROP CONSTRAINT "authority_removal_requests_tenant_id_merged_into_id_fkey";
--   ALTER TABLE "authority_removal_requests" DROP CONSTRAINT "authority_removal_requests_tenant_id_service_catalog_id_fkey";
--   DROP INDEX "authority_removal_requests_client_action_key";
--   DROP INDEX "authority_removal_requests_tenant_id_merged_into_id_idx";
--   DROP INDEX "authority_removal_requests_tenant_id_plate_idx";
--   ALTER TABLE "authority_removal_requests"
--     DROP COLUMN "owner_name", DROP COLUMN "vehicle_model", DROP COLUMN "vehicle_color", DROP COLUMN "service_catalog_id",
--     DROP COLUMN "raw_input", DROP COLUMN "joined_entries", DROP COLUMN "merged_into_id", DROP COLUMN "client_action_id",
--     DROP COLUMN "triaged_by", DROP COLUMN "triaged_at", DROP COLUMN "new_info_at";
--   ALTER TABLE "authority_removal_requests" ALTER COLUMN "plate" SET NOT NULL;
-- A última linha é recusada pelo banco enquanto houver pedido sem placa: nesse caso pule-a. Pedido nunca se apaga para
-- a volta caber; a coluna continua aceitando vazio até a triagem completar as placas.
-- ATENÇÃO: a volta apaga o que a triagem completou e o que o órgão mandou de novo. Guarde uma cópia da tabela antes.
BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE "authority_removal_requests"
  ALTER COLUMN "plate" DROP NOT NULL,
  ADD COLUMN "owner_name" TEXT,
  ADD COLUMN "vehicle_model" TEXT,
  ADD COLUMN "vehicle_color" TEXT,
  ADD COLUMN "service_catalog_id" UUID,
  ADD COLUMN "raw_input" JSONB,
  ADD COLUMN "joined_entries" JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN "merged_into_id" UUID,
  ADD COLUMN "client_action_id" TEXT,
  ADD COLUMN "triaged_by" UUID,
  ADD COLUMN "triaged_at" TIMESTAMPTZ(6),
  ADD COLUMN "new_info_at" TIMESTAMPTZ(6);
-- TRI:m-14 — chave composta: o serviço é sempre da mesma organização do pedido.
ALTER TABLE "authority_removal_requests" ADD CONSTRAINT "authority_removal_requests_tenant_id_service_catalog_id_fkey"
  FOREIGN KEY ("tenant_id", "service_catalog_id") REFERENCES "service_catalog"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "authority_removal_requests" ADD CONSTRAINT "authority_removal_requests_tenant_id_merged_into_id_fkey"
  FOREIGN KEY ("tenant_id", "merged_into_id") REFERENCES "authority_removal_requests"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "authority_removal_requests" ADD CONSTRAINT "authority_removal_requests_tenant_id_triaged_by_fkey"
  FOREIGN KEY ("tenant_id", "triaged_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- Só pedido encerrado aponta para outro, e nunca para si mesmo.
ALTER TABLE "authority_removal_requests" ADD CONSTRAINT "authority_removal_requests_merged_chk"
  CHECK ("merged_into_id" IS NULL OR ("status" = 'CANCELLED' AND "merged_into_id" <> "id"));
CREATE UNIQUE INDEX "authority_removal_requests_client_action_key"
  ON "authority_removal_requests" ("tenant_id", "credential_id", "client_action_id") WHERE "client_action_id" IS NOT NULL;
CREATE INDEX "authority_removal_requests_tenant_id_merged_into_id_idx" ON "authority_removal_requests" ("tenant_id", "merged_into_id");
CREATE INDEX "authority_removal_requests_tenant_id_plate_idx" ON "authority_removal_requests" ("tenant_id", "plate");
COMMIT;
