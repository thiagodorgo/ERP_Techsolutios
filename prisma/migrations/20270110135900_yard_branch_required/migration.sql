BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE "yards" ALTER COLUMN "branch_id" SET NOT NULL;
COMMIT;
