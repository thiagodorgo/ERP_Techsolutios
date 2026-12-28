-- B-SEG-FINANCEIRO-CARIMBO F2: motivo da escolha e recibo da simulação.
BEGIN;

ALTER TABLE "financial_yard_stamp_batches"
    ADD COLUMN "manual_reason" TEXT,
    ADD COLUMN "client_action_id" VARCHAR(128),
    ADD COLUMN "draft_receipt" JSONB,
    -- Chave de repetição sem autor furaria o índice único (nulo nunca repete no PostgreSQL).
    ADD CONSTRAINT "financial_yard_stamp_batches_draft_action_actor_check"
        CHECK ("client_action_id" IS NULL OR "created_by" IS NOT NULL);

CREATE UNIQUE INDEX "financial_yard_stamp_batches_draft_action_key"
    ON "financial_yard_stamp_batches" ("tenant_id", "created_by", "client_action_id")
    WHERE "client_action_id" IS NOT NULL AND "created_by" IS NOT NULL;

COMMIT;

-- down (executar numa transação; descarta os motivos e recibos da F2)
--   DROP INDEX "financial_yard_stamp_batches_draft_action_key";
--   ALTER TABLE "financial_yard_stamp_batches" DROP CONSTRAINT "financial_yard_stamp_batches_draft_action_actor_check", DROP COLUMN "draft_receipt", DROP COLUMN "client_action_id", DROP COLUMN "manual_reason";
