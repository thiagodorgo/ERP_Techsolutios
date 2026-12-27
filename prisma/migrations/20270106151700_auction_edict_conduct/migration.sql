-- Rollback operacional, somente após avaliar a perda da condução externa:
-- BEGIN;
-- ALTER TABLE "auction_edicts" DROP CONSTRAINT "auction_edicts_conduct_check";
-- ALTER TABLE "auction_edicts" DROP COLUMN "conduct";
-- COMMIT;
BEGIN;
ALTER TABLE "auction_edicts" ADD COLUMN "conduct" TEXT NOT NULL DEFAULT 'INTERNAL';
ALTER TABLE "auction_edicts" ADD CONSTRAINT "auction_edicts_conduct_check"
  CHECK ("conduct" IN ('INTERNAL', 'AUCTIONEER'));
COMMIT;
