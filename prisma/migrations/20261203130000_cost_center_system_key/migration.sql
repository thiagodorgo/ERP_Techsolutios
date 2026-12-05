-- B-LEG-M04-01 (conserto A-03 do PR #707) — marca de sistema do centro de custo padrão protegido.
-- system_key identifica o padrão interno (ex.: "administrativo") por organização; NULL em centros
-- comuns. Única por (tenant_id, system_key): múltiplos NULL são permitidos (centros comuns).
-- A coluna NÃO é aceita no payload público (create/update de cost_centers ignoram system_key).
-- Aditivo: ADD COLUMN + CREATE UNIQUE INDEX. Nenhum dado reescrito, apagado ou renomeado.
-- Rollback:
--   DROP INDEX IF EXISTS "cost_centers_tenant_id_system_key_key";
--   ALTER TABLE "cost_centers" DROP COLUMN IF EXISTS "system_key";

BEGIN;

ALTER TABLE "cost_centers" ADD COLUMN "system_key" TEXT;

CREATE UNIQUE INDEX "cost_centers_tenant_id_system_key_key"
  ON "cost_centers" ("tenant_id", "system_key");

COMMIT;
