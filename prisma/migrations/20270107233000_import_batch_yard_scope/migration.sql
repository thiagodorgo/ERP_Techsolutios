BEGIN;

ALTER TABLE "legacy_import_batches"
  ADD COLUMN "target_yard_legacy_id" TEXT,
  ADD COLUMN "dry_run" BOOLEAN NOT NULL DEFAULT false;

COMMIT;

-- Reversão manual só antes de registrar recortes ou simulações nos lotes.
-- rollback: BEGIN;
-- rollback: ALTER TABLE "legacy_import_batches" DROP COLUMN "target_yard_legacy_id", DROP COLUMN "dry_run";
-- rollback: COMMIT;
