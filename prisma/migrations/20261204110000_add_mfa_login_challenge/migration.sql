-- B-LEG-M11-05F. Rollback manual, somente se o código já tiver sido revertido:
-- DROP TABLE "mfa_login_challenges";
-- ALTER TABLE "mfa_enrollments" DROP COLUMN "failed_attempts", DROP COLUMN "locked_until";
-- ALTER TABLE "auth_sessions" DROP COLUMN "second_factor_at", DROP COLUMN "second_factor_method";
BEGIN;

CREATE TABLE "mfa_login_challenges" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "token_hash" CHAR(64) NOT NULL,
  "purpose" TEXT NOT NULL,
  "origin" TEXT NOT NULL,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "consumed_at" TIMESTAMPTZ(6),
  "revoked_at" TIMESTAMPTZ(6),
  "ip_address" TEXT,
  "user_agent" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "mfa_login_challenges_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "mfa_login_challenges_token_hash_key" UNIQUE ("token_hash"),
  CONSTRAINT "mfa_login_challenges_purpose_check" CHECK ("purpose" IN ('verify', 'enroll')),
  CONSTRAINT "mfa_login_challenges_origin_check" CHECK ("origin" IN ('login', 'tenant_switch')),
  CONSTRAINT "mfa_login_challenges_expiry_check" CHECK ("expires_at" > "created_at"),
  CONSTRAINT "mfa_login_challenges_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "mfa_login_challenges_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "mfa_login_challenges_one_open_per_user_key"
  ON "mfa_login_challenges" ("tenant_id", "user_id")
  WHERE "consumed_at" IS NULL AND "revoked_at" IS NULL;
CREATE INDEX "mfa_login_challenges_tenant_id_user_id_idx" ON "mfa_login_challenges" ("tenant_id", "user_id");
CREATE INDEX "mfa_login_challenges_tenant_id_expires_at_idx" ON "mfa_login_challenges" ("tenant_id", "expires_at");

ALTER TABLE "mfa_enrollments"
  ADD COLUMN "failed_attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "locked_until" TIMESTAMPTZ(6);

ALTER TABLE "auth_sessions"
  ADD COLUMN "second_factor_at" TIMESTAMPTZ(6),
  ADD COLUMN "second_factor_method" TEXT,
  ADD CONSTRAINT "auth_sessions_second_factor_method_check"
    CHECK ("second_factor_method" IS NULL OR "second_factor_method" IN ('totp', 'recovery_code', 'enrollment'));

ALTER TABLE "mfa_login_challenges" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "mfa_login_challenges" FORCE ROW LEVEL SECURITY;
CREATE POLICY "mfa_login_challenges_tenant_isolation" ON "mfa_login_challenges"
  USING ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid)
  WITH CHECK ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid);

COMMIT;
