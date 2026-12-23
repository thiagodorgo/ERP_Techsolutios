-- B-GRV-PROCESSO-ENTRADA-REENVIO (F1) — a abertura do processo ganha a chave do envio.
-- open_action_id: chave que a tela gera por abertura; open_request_hash: impressão digital do pedido (sha256, hexadecimal).
-- Só acrescenta: duas colunas vazias, a regra "as duas ou nenhuma" e o índice único parcial por organização e chave.
-- Processo que já existe, e abertura sem chave (remoção pela OS, carga, reentrada), ficam com as duas nulas e fora do índice.
-- Nunca por placa: reentrada é legítima e há veículo sem placa.
-- Volta (mesma transação):
--   DROP INDEX "impound_processes_open_action_key";
--   ALTER TABLE "impound_processes" DROP CONSTRAINT "impound_processes_open_action_pair_check";
--   ALTER TABLE "impound_processes" DROP COLUMN "open_request_hash", DROP COLUMN "open_action_id";

BEGIN;

SET LOCAL lock_timeout = '10s';

ALTER TABLE "impound_processes" ADD COLUMN "open_action_id" UUID, ADD COLUMN "open_request_hash" CHAR(64);

ALTER TABLE "impound_processes" ADD CONSTRAINT "impound_processes_open_action_pair_check"
  CHECK (("open_action_id" IS NULL) = ("open_request_hash" IS NULL));

CREATE UNIQUE INDEX "impound_processes_open_action_key"
  ON "impound_processes" ("tenant_id", "open_action_id") WHERE "open_action_id" IS NOT NULL;

COMMIT;
