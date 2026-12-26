BEGIN;
ALTER TABLE "work_orders" ADD COLUMN "request_source" TEXT;
ALTER TABLE "work_orders" ADD COLUMN "request_source_description" TEXT;
ALTER TABLE "work_orders" ADD COLUMN "requester_phone" TEXT;
COMMIT;
