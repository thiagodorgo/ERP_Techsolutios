-- D-DONO-3012-RETORNO-PESSOA-UNICA e D-DONO-3012-ENVIADO-POR-FORA. Aditiva: colunas novas e regra de conferência
-- afrouxada SÓ para a confirmação com motivo (pátio sem outra pessoa habilitada).
-- Rollback (apaga as marcas e os motivos; preservar antes. Só roda sem lançamento de lote enviado por fora):
--   ALTER TABLE "auction_return_entries" DROP CONSTRAINT "auction_return_entries_status_chk";
--   ALTER TABLE "auction_return_entries" ADD CONSTRAINT "auction_return_entries_status_chk" CHECK (
--       ("status" = 'PENDING' AND "reviewed_by" IS NULL AND "reviewed_at" IS NULL AND "sale_id" IS NULL)
--       OR ("status" = 'RETURNED' AND "reviewed_by" IS NOT NULL AND "reviewed_at" IS NOT NULL
--           AND "review_reason" IS NOT NULL AND "sale_id" IS NULL)
--       OR ("status" = 'CONFIRMED' AND "reviewed_by" IS NOT NULL AND "reviewed_by" <> "created_by"
--           AND "reviewed_at" IS NOT NULL AND "sale_id" IS NOT NULL)
--   );
--   ALTER TABLE "auction_return_entries" DROP COLUMN "sole_reason", ALTER COLUMN "dispatch_item_id" SET NOT NULL;
--   ALTER TABLE "auction_lots" DROP CONSTRAINT "auction_lots_sent_outside_chk", DROP COLUMN "sent_outside_on",
--     DROP COLUMN "sent_outside_reason", DROP COLUMN "sent_outside_by", DROP COLUMN "sent_outside_at";
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "auction_lots"
  ADD COLUMN "sent_outside_on" DATE,
  ADD COLUMN "sent_outside_reason" TEXT,
  ADD COLUMN "sent_outside_by" UUID,
  ADD COLUMN "sent_outside_at" TIMESTAMPTZ(6),
  ADD CONSTRAINT "auction_lots_sent_outside_chk" CHECK (
    num_nonnulls("sent_outside_on", "sent_outside_reason", "sent_outside_by", "sent_outside_at") IN (0, 4)
  );

ALTER TABLE "auction_return_entries"
  ALTER COLUMN "dispatch_item_id" DROP NOT NULL,
  ADD COLUMN "sole_reason" TEXT,
  DROP CONSTRAINT "auction_return_entries_status_chk",
  ADD CONSTRAINT "auction_return_entries_status_chk" CHECK (
    ("status" = 'PENDING' AND "reviewed_by" IS NULL AND "reviewed_at" IS NULL AND "sale_id" IS NULL AND "sole_reason" IS NULL)
    OR ("status" = 'RETURNED' AND "reviewed_by" IS NOT NULL AND "reviewed_at" IS NOT NULL
        AND "review_reason" IS NOT NULL AND "sale_id" IS NULL AND "sole_reason" IS NULL)
    OR ("status" = 'CONFIRMED' AND "reviewed_by" IS NOT NULL AND "reviewed_at" IS NOT NULL AND "sale_id" IS NOT NULL
        AND (("reviewed_by" <> "created_by" AND "sole_reason" IS NULL)
          OR ("reviewed_by" = "created_by" AND "sole_reason" IS NOT NULL AND length(btrim("sole_reason")) > 0)))
  );
COMMIT;
