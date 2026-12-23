-- B-GRV-PROCESSO-ENTRADA-REENVIO (F2) — a anulação guarda de qual processo o anulado é repetido.
-- Só acrescenta: uma coluna vazia, a ligação com o processo que fica (mesma organização) e a regra "nunca ele mesmo".
-- Anulação que já existe, e anulação comum, ficam com a coluna nula. Nada é apagado nem alterado.
-- ATENÇÃO na volta: depois de haver anulação de repetido, ela apaga desta tabela a ligação entre os dois processos (o evento
-- da cadeia de custódia do anulado continua dizendo qual ficou).
-- Volta (mesma transação):
--   ALTER TABLE "impound_void_actions" DROP CONSTRAINT "impound_void_actions_duplicate_not_self_check";
--   ALTER TABLE "impound_void_actions" DROP CONSTRAINT "impound_void_actions_duplicate_of_fkey";
--   ALTER TABLE "impound_void_actions" DROP COLUMN "duplicate_of_process_id";

BEGIN;

SET LOCAL lock_timeout = '10s';

ALTER TABLE "impound_void_actions" ADD COLUMN "duplicate_of_process_id" UUID;

ALTER TABLE "impound_void_actions" ADD CONSTRAINT "impound_void_actions_duplicate_of_fkey"
  FOREIGN KEY ("tenant_id", "duplicate_of_process_id") REFERENCES "impound_processes" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "impound_void_actions" ADD CONSTRAINT "impound_void_actions_duplicate_not_self_check"
  CHECK ("duplicate_of_process_id" IS DISTINCT FROM "process_id");

COMMIT;
