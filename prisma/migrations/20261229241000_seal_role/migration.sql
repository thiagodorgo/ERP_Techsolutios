BEGIN;
ALTER TABLE "official_authority_seals" ADD COLUMN "role_title" TEXT;
DROP INDEX "official_authority_seals_tenant_branch_authority_key";
CREATE UNIQUE INDEX "official_authority_seals_active_role_key" ON "official_authority_seals" ("tenant_id", "branch_id", "authority_unit_id", "role_title") WHERE "status" = 'ACTIVE';
COMMIT;
