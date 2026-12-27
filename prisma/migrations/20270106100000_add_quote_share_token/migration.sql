BEGIN;

-- O segredo nunca é persistido: somente o SHA-256 do UUID enviado ao destinatário.
ALTER TABLE "purchase_quotes"
  ADD COLUMN "share_token_hash" TEXT,
  ADD COLUMN "share_token_expires_at" TIMESTAMPTZ,
  ADD COLUMN "share_token_used_at" TIMESTAMPTZ,
  ADD COLUMN "share_revoked_at" TIMESTAMPTZ,
  ADD COLUMN "share_snapshot" JSONB;
CREATE UNIQUE INDEX "purchase_quotes_share_token_hash_key" ON "purchase_quotes" ("share_token_hash");

CREATE TABLE "purchase_quote_share_access" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "purchase_quote_id" UUID NOT NULL,
  "opened_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "consumed" BOOLEAN NOT NULL,
  "remote_hash" TEXT,
  CONSTRAINT "purchase_quote_share_access_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "purchase_quote_share_access_tenant_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "purchase_quote_share_access_tenant_quote_fkey" FOREIGN KEY ("tenant_id", "purchase_quote_id") REFERENCES "purchase_quotes" ("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "purchase_quote_share_access_tenant_quote_opened_idx" ON "purchase_quote_share_access" ("tenant_id", "purchase_quote_id", "opened_at");
ALTER TABLE "purchase_quote_share_access" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "purchase_quote_share_access" FORCE ROW LEVEL SECURITY;
CREATE POLICY "purchase_quote_share_access_tenant_isolation" ON "purchase_quote_share_access"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

-- A transação pública configura somente o hash da credencial; jamais aceita tenant do cliente.
CREATE POLICY "purchase_quotes_share_lookup_select" ON "purchase_quotes" FOR SELECT
  USING (share_token_hash IS NOT NULL AND share_token_hash = NULLIF(current_setting('app.purchase_quote_share_hash', true), ''));
CREATE POLICY "purchase_quotes_share_lookup_update" ON "purchase_quotes" FOR UPDATE
  USING (share_token_hash IS NOT NULL AND share_token_hash = NULLIF(current_setting('app.purchase_quote_share_hash', true), ''))
  WITH CHECK (share_token_hash IS NOT NULL AND share_token_hash = NULLIF(current_setting('app.purchase_quote_share_hash', true), ''));

COMMIT;
