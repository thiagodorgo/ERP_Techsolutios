BEGIN;
CREATE TABLE "provider_connections" (
 "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(), "tenant_id" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE RESTRICT,
 "kind" TEXT NOT NULL, "provider" TEXT NOT NULL, "environment" TEXT NOT NULL CHECK ("environment" IN ('sandbox','production')),
 "label" TEXT NOT NULL CHECK (length("label") BETWEEN 1 AND 80), "status" TEXT NOT NULL DEFAULT 'draft' CHECK ("status" IN ('draft','active','retired')),
 "is_default" BOOLEAN NOT NULL DEFAULT false, "created_by" UUID NOT NULL, "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
 "activated_by" UUID, "activated_at" TIMESTAMPTZ, "retired_by" UUID, "retired_at" TIMESTAMPTZ, "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK (NOT "is_default" OR "status" = 'active'),
 CHECK (("kind" = 'payment' AND "provider" IN ('stripe','asaas')) OR ("kind" = 'invoice' AND "provider" IN ('focusnfe','nfeio','plugnotas','webmaniabr','notagateway'))),
 UNIQUE ("tenant_id", "id"), UNIQUE ("tenant_id", "id", "kind"), UNIQUE ("tenant_id", "id", "kind", "environment")
);
CREATE UNIQUE INDEX "provider_connections_default_key" ON "provider_connections"("tenant_id", "kind", "environment") WHERE "is_default";
CREATE TABLE "provider_connection_credentials" (
 "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(), "tenant_id" UUID NOT NULL, "connection_id" UUID NOT NULL,
 "kind" TEXT NOT NULL CHECK ("kind" IN ('api_token','webhook_secret')), "ciphertext" BYTEA NOT NULL,
 "iv" BYTEA NOT NULL CHECK (octet_length("iv") = 12), "auth_tag" BYTEA NOT NULL CHECK (octet_length("auth_tag") = 16),
 "key_version" INTEGER NOT NULL CHECK ("key_version" > 0), "last4" TEXT, "created_by" UUID NOT NULL,
 "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(), "rotated_from_id" UUID, "revoked_at" TIMESTAMPTZ,
 FOREIGN KEY ("tenant_id", "connection_id") REFERENCES "provider_connections"("tenant_id", "id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "provider_connection_credentials_live_key" ON "provider_connection_credentials"("tenant_id", "connection_id", "kind") WHERE "revoked_at" IS NULL;
ALTER TABLE "provider_connections" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "provider_connections" FORCE ROW LEVEL SECURITY;
CREATE POLICY "provider_connections_tenant_policy" ON "provider_connections" USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER TABLE "provider_connection_credentials" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "provider_connection_credentials" FORCE ROW LEVEL SECURITY;
CREATE POLICY "provider_connection_credentials_tenant_policy" ON "provider_connection_credentials" USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
COMMIT;
