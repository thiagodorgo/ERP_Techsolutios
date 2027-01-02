-- B-MFA-CONFIAR-30 (D-DONO-0201-MFA-30-DIAS) — "Confiar neste navegador por 30 dias".
-- Volta manual, somente se o código já tiver sido revertido (a 1ª linha reclassifica as sessões abertas por confiança):
-- UPDATE "auth_sessions" SET "second_factor_method" = 'totp' WHERE "second_factor_method" = 'trusted_browser';
-- ALTER TABLE "auth_sessions" DROP CONSTRAINT "auth_sessions_second_factor_method_check",
--   ADD CONSTRAINT "auth_sessions_second_factor_method_check"
--   CHECK ("second_factor_method" IS NULL OR "second_factor_method" IN ('totp', 'recovery_code', 'enrollment'));
-- DROP TABLE "trusted_browsers";
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE "trusted_browsers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "token_hash" CHAR(64) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "last_used_at" TIMESTAMPTZ(6),
  "revoked_at" TIMESTAMPTZ(6),
  "revoked_reason" TEXT,
  CONSTRAINT "trusted_browsers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "trusted_browsers_expiry_check"
    CHECK ("expires_at" > "created_at" AND "expires_at" <= "created_at" + interval '720 hours'),
  CONSTRAINT "trusted_browsers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "trusted_browsers_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "trusted_browsers_enrollment_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "mfa_enrollments"("tenant_id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "trusted_browsers_token_hash_key" ON "trusted_browsers" ("token_hash");
CREATE INDEX "trusted_browsers_open_by_user_idx" ON "trusted_browsers" ("tenant_id", "user_id") WHERE "revoked_at" IS NULL;

ALTER TABLE "auth_sessions" DROP CONSTRAINT "auth_sessions_second_factor_method_check";
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_second_factor_method_check"
  CHECK ("second_factor_method" IS NULL OR "second_factor_method" IN ('totp', 'recovery_code', 'enrollment', 'trusted_browser'));

ALTER TABLE "trusted_browsers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "trusted_browsers" FORCE ROW LEVEL SECURITY;
CREATE POLICY "trusted_browsers_tenant_isolation" ON "trusted_browsers"
  USING ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid)
  WITH CHECK ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid);

COMMIT;
