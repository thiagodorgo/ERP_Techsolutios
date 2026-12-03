BEGIN;

CREATE TABLE "user_invitations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "email" TEXT NOT NULL,
  "token_hash" CHAR(64) NOT NULL,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "used_at" TIMESTAMPTZ(6),
  "revoked_at" TIMESTAMPTZ(6),
  "created_by" UUID,
  "updated_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "user_invitations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "user_invitations_token_hash_key" UNIQUE ("token_hash"),
  CONSTRAINT "user_invitations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "user_invitations_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "user_invitations_expiry_check" CHECK ("expires_at" > "created_at")
);

CREATE UNIQUE INDEX "user_invitations_one_open_per_user_key"
  ON "user_invitations" ("tenant_id", "user_id")
  WHERE "used_at" IS NULL AND "revoked_at" IS NULL;
CREATE INDEX "user_invitations_tenant_id_user_id_idx" ON "user_invitations" ("tenant_id", "user_id");
CREATE INDEX "user_invitations_tenant_id_expires_at_idx" ON "user_invitations" ("tenant_id", "expires_at");

CREATE TABLE "password_recovery_challenges" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "token_hash" CHAR(64) NOT NULL,
  "request_hash" CHAR(64),
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "used_at" TIMESTAMPTZ(6),
  "revoked_at" TIMESTAMPTZ(6),
  "created_by" UUID,
  "updated_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "password_recovery_challenges_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "password_recovery_challenges_token_hash_key" UNIQUE ("token_hash"),
  CONSTRAINT "password_recovery_challenges_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "password_recovery_challenges_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "password_recovery_challenges_expiry_check" CHECK ("expires_at" > "created_at")
);

CREATE UNIQUE INDEX "password_recovery_one_open_per_user_key"
  ON "password_recovery_challenges" ("tenant_id", "user_id")
  WHERE "used_at" IS NULL AND "revoked_at" IS NULL;
CREATE INDEX "password_recovery_challenges_tenant_id_user_id_idx" ON "password_recovery_challenges" ("tenant_id", "user_id");
CREATE INDEX "password_recovery_challenges_tenant_id_expires_at_idx" ON "password_recovery_challenges" ("tenant_id", "expires_at");

CREATE TABLE "mfa_enrollments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "encrypted_secret" TEXT NOT NULL,
  "secret_iv" TEXT NOT NULL,
  "secret_auth_tag" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "verified_at" TIMESTAMPTZ(6),
  "revoked_at" TIMESTAMPTZ(6),
  "last_totp_step" BIGINT,
  "created_by" UUID,
  "updated_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "mfa_enrollments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "mfa_enrollments_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "mfa_enrollments_tenant_id_user_id_key" UNIQUE ("tenant_id", "user_id"),
  CONSTRAINT "mfa_enrollments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "mfa_enrollments_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "mfa_enrollments_status_check" CHECK ("status" IN ('pending', 'active', 'revoked'))
);

CREATE INDEX "mfa_enrollments_tenant_id_status_idx" ON "mfa_enrollments" ("tenant_id", "status");

CREATE TABLE "mfa_recovery_codes" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "enrollment_id" UUID NOT NULL,
  "code_hash" CHAR(64) NOT NULL,
  "used_at" TIMESTAMPTZ(6),
  "created_by" UUID,
  "updated_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "mfa_recovery_codes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "mfa_recovery_codes_code_hash_key" UNIQUE ("code_hash"),
  CONSTRAINT "mfa_recovery_codes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "mfa_recovery_codes_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "mfa_recovery_codes_tenant_id_enrollment_id_fkey" FOREIGN KEY ("tenant_id", "enrollment_id") REFERENCES "mfa_enrollments"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "mfa_recovery_codes_tenant_id_user_id_used_at_idx" ON "mfa_recovery_codes" ("tenant_id", "user_id", "used_at");
CREATE INDEX "mfa_recovery_codes_tenant_id_enrollment_id_idx" ON "mfa_recovery_codes" ("tenant_id", "enrollment_id");

ALTER TABLE "user_invitations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "user_invitations" FORCE ROW LEVEL SECURITY;
CREATE POLICY "user_invitations_tenant_isolation" ON "user_invitations"
  USING ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid)
  WITH CHECK ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid);

ALTER TABLE "password_recovery_challenges" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "password_recovery_challenges" FORCE ROW LEVEL SECURITY;
CREATE POLICY "password_recovery_challenges_tenant_isolation" ON "password_recovery_challenges"
  USING ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid)
  WITH CHECK ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid);

ALTER TABLE "mfa_enrollments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "mfa_enrollments" FORCE ROW LEVEL SECURITY;
CREATE POLICY "mfa_enrollments_tenant_isolation" ON "mfa_enrollments"
  USING ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid)
  WITH CHECK ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid);

ALTER TABLE "mfa_recovery_codes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "mfa_recovery_codes" FORCE ROW LEVEL SECURITY;
CREATE POLICY "mfa_recovery_codes_tenant_isolation" ON "mfa_recovery_codes"
  USING ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid)
  WITH CHECK ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid);

COMMIT;
