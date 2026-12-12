BEGIN;

ALTER TABLE "process_charges"
  ADD COLUMN "client_action_id" UUID;

CREATE UNIQUE INDEX "process_charges_removal_client_action_key"
  ON "process_charges" ("tenant_id", "client_action_id")
  WHERE client_action_id IS NOT NULL AND kind = 'REMOVAL';

COMMIT;

-- Rollback manual documentado (não executado):
-- DROP INDEX "process_charges_removal_client_action_key";
-- ALTER TABLE "process_charges" DROP COLUMN "client_action_id";
