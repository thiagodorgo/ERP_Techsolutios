BEGIN;

CREATE TABLE "user_access_scopes" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "scope_type" TEXT NOT NULL,
  "branch_id" UUID,
  "yard_id" UUID,
  "team_id" UUID,
  "jurisdiction_profile_id" UUID,
  "created_by" UUID NOT NULL,
  "updated_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "user_access_scopes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "user_access_scopes_exact_scope_check" CHECK (
    ("scope_type" = 'ORGANIZATION' AND "branch_id" IS NULL AND "yard_id" IS NULL AND "team_id" IS NULL AND "jurisdiction_profile_id" IS NULL)
    OR ("scope_type" = 'BRANCH' AND "branch_id" IS NOT NULL AND "yard_id" IS NULL AND "team_id" IS NULL AND "jurisdiction_profile_id" IS NULL)
    OR ("scope_type" = 'YARD' AND "branch_id" IS NULL AND "yard_id" IS NOT NULL AND "team_id" IS NULL AND "jurisdiction_profile_id" IS NULL)
    OR ("scope_type" = 'TEAM' AND "branch_id" IS NULL AND "yard_id" IS NULL AND "team_id" IS NOT NULL AND "jurisdiction_profile_id" IS NULL)
    OR ("scope_type" = 'AUTHORITY' AND "branch_id" IS NULL AND "yard_id" IS NULL AND "team_id" IS NULL AND "jurisdiction_profile_id" IS NOT NULL)
  )
);

CREATE UNIQUE INDEX "user_access_scopes_tenant_id_id_key" ON "user_access_scopes"("tenant_id", "id");
CREATE UNIQUE INDEX "user_access_scopes_org_key" ON "user_access_scopes"("tenant_id", "user_id") WHERE "scope_type" = 'ORGANIZATION';
CREATE UNIQUE INDEX "user_access_scopes_branch_key" ON "user_access_scopes"("tenant_id", "user_id", "branch_id") WHERE "scope_type" = 'BRANCH';
CREATE UNIQUE INDEX "user_access_scopes_yard_key" ON "user_access_scopes"("tenant_id", "user_id", "yard_id") WHERE "scope_type" = 'YARD';
CREATE UNIQUE INDEX "user_access_scopes_team_key" ON "user_access_scopes"("tenant_id", "user_id", "team_id") WHERE "scope_type" = 'TEAM';
CREATE UNIQUE INDEX "user_access_scopes_authority_key" ON "user_access_scopes"("tenant_id", "user_id", "jurisdiction_profile_id") WHERE "scope_type" = 'AUTHORITY';
CREATE INDEX "user_access_scopes_tenant_user_type_idx" ON "user_access_scopes"("tenant_id", "user_id", "scope_type");
CREATE INDEX "user_access_scopes_tenant_branch_idx" ON "user_access_scopes"("tenant_id", "branch_id");
CREATE INDEX "user_access_scopes_tenant_yard_idx" ON "user_access_scopes"("tenant_id", "yard_id");
CREATE INDEX "user_access_scopes_tenant_team_idx" ON "user_access_scopes"("tenant_id", "team_id");
CREATE INDEX "user_access_scopes_tenant_authority_idx" ON "user_access_scopes"("tenant_id", "jurisdiction_profile_id");

ALTER TABLE "user_access_scopes" ADD CONSTRAINT "user_access_scopes_tenant_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "user_access_scopes" ADD CONSTRAINT "user_access_scopes_user_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "user_access_scopes" ADD CONSTRAINT "user_access_scopes_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "user_access_scopes" ADD CONSTRAINT "user_access_scopes_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "user_access_scopes" ADD CONSTRAINT "user_access_scopes_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "user_access_scopes" ADD CONSTRAINT "user_access_scopes_yard_fkey" FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "user_access_scopes" ADD CONSTRAINT "user_access_scopes_team_fkey" FOREIGN KEY ("tenant_id", "team_id") REFERENCES "teams"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "user_access_scopes" ADD CONSTRAINT "user_access_scopes_authority_fkey" FOREIGN KEY ("tenant_id", "jurisdiction_profile_id") REFERENCES "jurisdiction_profiles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "user_access_scopes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "user_access_scopes" FORCE ROW LEVEL SECURITY;
CREATE POLICY "user_access_scopes_tenant_isolation" ON "user_access_scopes"
  USING ("tenant_id" = current_setting('app.current_tenant_id')::uuid)
  WITH CHECK ("tenant_id" = current_setting('app.current_tenant_id')::uuid);

COMMIT;
