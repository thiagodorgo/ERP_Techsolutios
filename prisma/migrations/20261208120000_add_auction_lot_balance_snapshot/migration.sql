BEGIN;
ALTER TABLE "auction_lots" ADD COLUMN "balance_snapshot" NUMERIC(12,2);
ALTER TABLE "auction_lots" ADD COLUMN "balance_as_of" DATE;
ALTER TABLE "auction_lots" ADD COLUMN "balance_as_of_source" TEXT;
ALTER TABLE "auction_lots" ADD CONSTRAINT "auction_lots_balance_snapshot_nonnegative_ck" CHECK ("balance_snapshot" IS NULL OR "balance_snapshot" >= 0);
ALTER TABLE "auction_lots" ADD CONSTRAINT "auction_lots_balance_as_of_source_ck" CHECK ("balance_as_of_source" IS NULL OR "balance_as_of_source" IN ('requested','frozen','now'));
COMMIT;
