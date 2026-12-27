BEGIN;

ALTER TABLE "user_creation_log" ADD COLUMN "group_manager_grant_id" UUID;

CREATE INDEX "user_creation_log_tenant_id_group_manager_grant_id_idx"
  ON "user_creation_log"("tenant_id", "group_manager_grant_id");

COMMIT;
