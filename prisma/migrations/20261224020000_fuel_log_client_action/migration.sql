-- B-FROTA-INTERLIGADA F0a: chave do pedido de abastecimento. O reenvio do mesmo pedido devolve o que já foi gravado, sem
-- baixar o estoque de novo. Só acrescenta; nenhuma linha antiga muda.
BEGIN;

SET LOCAL lock_timeout = '10s';

ALTER TABLE "fuel_logs" ADD COLUMN "client_action_id" UUID, ADD COLUMN "client_action_fingerprint" CHAR(64);

ALTER TABLE "fuel_logs" ADD CONSTRAINT "fuel_logs_client_action_pair_check"
  CHECK (("client_action_id" IS NULL) = ("client_action_fingerprint" IS NULL));

CREATE UNIQUE INDEX "fuel_logs_client_action_key"
  ON "fuel_logs" ("tenant_id", "client_action_id") WHERE "client_action_id" IS NOT NULL;

COMMIT;

-- ROLLBACK manual documentado (não executado; nenhum valor muda):
--   DROP INDEX IF EXISTS "fuel_logs_client_action_key";
--   ALTER TABLE "fuel_logs" DROP CONSTRAINT IF EXISTS "fuel_logs_client_action_pair_check";
--   ALTER TABLE "fuel_logs" DROP COLUMN IF EXISTS "client_action_fingerprint";
--   ALTER TABLE "fuel_logs" DROP COLUMN IF EXISTS "client_action_id";
