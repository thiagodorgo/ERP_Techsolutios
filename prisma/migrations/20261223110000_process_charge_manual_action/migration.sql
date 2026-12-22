-- B-GRV-COBRANCA-MANUAL-REENVIO: chave própria do lançamento à mão. NUNCA usar client_action_id aqui: em ADJUSTMENT,
-- essa coluna preenchida marca o reajuste de remoção na saída e muda o saldo. Só acrescenta; nenhuma linha antiga muda.
BEGIN;

SET LOCAL lock_timeout = '10s';

ALTER TABLE "process_charges" ADD COLUMN "manual_action_id" UUID, ADD COLUMN "manual_request_hash" CHAR(64);

ALTER TABLE "process_charges" ADD CONSTRAINT "process_charges_manual_action_pair_check"
  CHECK (("manual_action_id" IS NULL) = ("manual_request_hash" IS NULL));

CREATE UNIQUE INDEX "process_charges_manual_action_key"
  ON "process_charges" ("tenant_id", "manual_action_id") WHERE "manual_action_id" IS NOT NULL;

COMMIT;

-- ROLLBACK manual documentado (não executado; nenhum valor muda):
--   DROP INDEX IF EXISTS "process_charges_manual_action_key";
--   ALTER TABLE "process_charges" DROP CONSTRAINT IF EXISTS "process_charges_manual_action_pair_check";
--   ALTER TABLE "process_charges" DROP COLUMN IF EXISTS "manual_request_hash";
--   ALTER TABLE "process_charges" DROP COLUMN IF EXISTS "manual_action_id";
