-- Gasto retirado do relatório devolvido: a linha e o comprovante ficam; a retirada é um registro com quem, quando e por quê.
BEGIN;

ALTER TABLE "expense_items"
  ADD COLUMN "withdrawn_at" TIMESTAMPTZ(6),
  ADD COLUMN "withdrawn_by" UUID,
  ADD COLUMN "withdrawal_reason" TEXT,
  ADD CONSTRAINT "expense_items_withdrawal_complete_check" CHECK (
    ("withdrawn_at" IS NULL AND "withdrawn_by" IS NULL AND "withdrawal_reason" IS NULL)
    OR ("withdrawn_at" IS NOT NULL AND "withdrawn_by" IS NOT NULL
      AND "withdrawal_reason" IS NOT NULL AND btrim("withdrawal_reason") <> '')
  );

COMMIT;
