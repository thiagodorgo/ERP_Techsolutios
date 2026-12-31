-- B-LEG-M06-07 — retorno do leilão: o valor lançado por uma pessoa espera a conferência de OUTRA antes de virar venda.
-- Aditiva: tabela nova, com RLS FORCE. Uma linha é um lançamento; só a conferência grava a venda (auction_attempts).
-- Rollback (apaga os lançamentos; preservar os registros antes de executar):
--   DROP TABLE "auction_return_entries";
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE "auction_return_entries" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "event_id" UUID NOT NULL,
  "dispatch_item_id" UUID NOT NULL,
  "lot_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "round_number" INTEGER NOT NULL,
  "client_action_id" UUID NOT NULL,
  "sale_amount" DECIMAL(12,2) NOT NULL,
  "winner_name" TEXT,
  "winner_document_type" TEXT,
  "winner_document_number" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "reviewed_by" UUID,
  "reviewed_at" TIMESTAMPTZ(6),
  "review_reason" TEXT,
  "sale_id" UUID,
  CONSTRAINT "auction_return_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "auction_return_entries_event_fkey" FOREIGN KEY ("tenant_id", "event_id") REFERENCES "auction_events"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_return_entries_item_fkey" FOREIGN KEY ("tenant_id", "dispatch_item_id") REFERENCES "auction_lot_dispatch_items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_return_entries_lot_fkey" FOREIGN KEY ("tenant_id", "lot_id") REFERENCES "auction_lots"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_return_entries_process_fkey" FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_return_entries_sale_fkey" FOREIGN KEY ("tenant_id", "sale_id") REFERENCES "auction_attempts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_return_entries_amount_chk" CHECK ("sale_amount" >= 100.00),
  CONSTRAINT "auction_return_entries_round_chk" CHECK ("round_number" >= 1),
  CONSTRAINT "auction_return_entries_winner_chk" CHECK (
    num_nonnulls("winner_name", "winner_document_type", "winner_document_number") IN (0, 3)
  ),
  CONSTRAINT "auction_return_entries_status_chk" CHECK (
    ("status" = 'PENDING' AND "reviewed_by" IS NULL AND "reviewed_at" IS NULL AND "sale_id" IS NULL)
    OR ("status" = 'RETURNED' AND "reviewed_by" IS NOT NULL AND "reviewed_at" IS NOT NULL
        AND "review_reason" IS NOT NULL AND "sale_id" IS NULL)
    OR ("status" = 'CONFIRMED' AND "reviewed_by" IS NOT NULL AND "reviewed_by" <> "created_by"
        AND "reviewed_at" IS NOT NULL AND "sale_id" IS NOT NULL)
  )
);
CREATE UNIQUE INDEX "auction_return_entries_action_key" ON "auction_return_entries"("tenant_id", "client_action_id");
CREATE INDEX "auction_return_entries_event_idx" ON "auction_return_entries"("tenant_id", "event_id");
CREATE INDEX "auction_return_entries_item_idx" ON "auction_return_entries"("tenant_id", "dispatch_item_id", "created_at");
-- Um lote tem no máximo um lançamento à espera de conferência.
CREATE UNIQUE INDEX "auction_return_entries_pending_key" ON "auction_return_entries"("tenant_id", "lot_id") WHERE "status" = 'PENDING';

ALTER TABLE "auction_return_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "auction_return_entries" FORCE ROW LEVEL SECURITY;
CREATE POLICY "auction_return_entries_tenant_isolation" ON "auction_return_entries"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
COMMIT;
