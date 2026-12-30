BEGIN;
CREATE TABLE "auctioneer_portal_keys" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "auctioneer_id" UUID NOT NULL,
  "secret_hash" TEXT NOT NULL,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "revoked_by" UUID,
  "revoked_at" TIMESTAMPTZ(6),
  "revoke_reason" TEXT,
  CONSTRAINT "auctioneer_portal_keys_pkey" PRIMARY KEY ("tenant_id", "id"),
  CONSTRAINT "auctioneer_portal_keys_tenant_fk" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "auctioneer_portal_keys_auctioneer_fk" FOREIGN KEY ("tenant_id", "auctioneer_id")
    REFERENCES "official_auctioneers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "auctioneer_portal_keys_secret_hash_chk" CHECK ("secret_hash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "auctioneer_portal_keys_validity_chk" CHECK ("expires_at" > "created_at"),
  CONSTRAINT "auctioneer_portal_keys_revocation_chk" CHECK (
    ("revoked_by" IS NULL AND "revoked_at" IS NULL AND "revoke_reason" IS NULL)
    OR ("revoked_by" IS NOT NULL AND "revoked_at" IS NOT NULL AND "revoke_reason" IS NOT NULL
        AND "revoke_reason" ~ '[^[:space:]]')
  )
);
CREATE UNIQUE INDEX "auctioneer_portal_keys_current_key"
  ON "auctioneer_portal_keys" ("tenant_id", "auctioneer_id") WHERE "revoked_at" IS NULL;
ALTER TABLE "auctioneer_portal_keys" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "auctioneer_portal_keys" FORCE ROW LEVEL SECURITY;
CREATE POLICY "auctioneer_portal_keys_tenant_isolation" ON "auctioneer_portal_keys"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

CREATE TABLE "auctioneer_portal_accesses" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "key_id" UUID NOT NULL,
  "dispatch_id" UUID,
  "action" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "ip_hash" TEXT NOT NULL,
  "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "auctioneer_portal_accesses_pkey" PRIMARY KEY ("tenant_id", "id"),
  CONSTRAINT "auctioneer_portal_accesses_tenant_fk" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "auctioneer_portal_accesses_key_fk" FOREIGN KEY ("tenant_id", "key_id")
    REFERENCES "auctioneer_portal_keys"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "auctioneer_portal_accesses_dispatch_fk" FOREIGN KEY ("tenant_id", "dispatch_id")
    REFERENCES "auction_lot_dispatches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "auctioneer_portal_accesses_action_chk" CHECK (
    ("action" = 'ENTER' AND "dispatch_id" IS NULL)
    OR ("action" IN ('DOWNLOAD', 'CONFIRM') AND "dispatch_id" IS NOT NULL)
  ),
  CONSTRAINT "auctioneer_portal_accesses_outcome_chk" CHECK ("outcome" IN ('ALLOWED', 'DENIED'))
);
CREATE INDEX "auctioneer_portal_accesses_key_idx"
  ON "auctioneer_portal_accesses" ("tenant_id", "key_id", "occurred_at" DESC);
ALTER TABLE "auctioneer_portal_accesses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "auctioneer_portal_accesses" FORCE ROW LEVEL SECURITY;
CREATE POLICY "auctioneer_portal_accesses_tenant_isolation" ON "auctioneer_portal_accesses"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
COMMIT;

-- Rollback manual, somente com backup e sem chaves ou acessos a preservar:
-- BEGIN;
-- DROP TABLE "auctioneer_portal_accesses";
-- DROP TABLE "auctioneer_portal_keys";
-- COMMIT;
