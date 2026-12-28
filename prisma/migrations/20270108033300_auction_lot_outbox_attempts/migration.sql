-- Volta manual: execute as linhas "rollback" sem o prefixo de comentário.
-- Faça a volta antes de o consumidor gravar progresso; remover as colunas
-- descarta tentativas, agendamento, conclusão e erro já registrados.
-- rollback: BEGIN;
-- rollback: ALTER TABLE "auction_lot_dispatch_outboxes"
-- rollback:   DROP COLUMN "attempts",
-- rollback:   DROP COLUMN "next_attempt_at",
-- rollback:   DROP COLUMN "processed_at",
-- rollback:   DROP COLUMN "last_error_code";
-- rollback: COMMIT;

BEGIN;

ALTER TABLE "auction_lot_dispatch_outboxes"
  ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "next_attempt_at" TIMESTAMPTZ(6),
  ADD COLUMN "processed_at" TIMESTAMPTZ(6),
  ADD COLUMN "last_error_code" TEXT;

COMMIT;
