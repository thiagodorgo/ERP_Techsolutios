-- Recibo durável da criação, edição e vinculação de pessoas.
-- Volta em banco descartável: DROP TABLE "party_write_receipts";
BEGIN;

CREATE TABLE "party_write_receipts" (
  "tenant_id" UUID NOT NULL,
  "actor_user_id" UUID NOT NULL,
  "client_action_id" TEXT NOT NULL,
  "payload_hash" TEXT NOT NULL,
  "response" JSONB,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "party_write_receipts_pkey" PRIMARY KEY ("tenant_id", "actor_user_id", "client_action_id"),
  CONSTRAINT "party_write_receipts_actor_fkey" FOREIGN KEY ("tenant_id", "actor_user_id")
    REFERENCES "users"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "party_write_receipts_key_chk" CHECK ("client_action_id" ~ '^[A-Za-z0-9_-]{1,128}$'),
  CONSTRAINT "party_write_receipts_payload_chk" CHECK ("payload_hash" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "party_write_receipts_response_chk" CHECK (jsonb_typeof("response") = 'object')
);

ALTER TABLE "party_write_receipts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "party_write_receipts" FORCE ROW LEVEL SECURITY;
CREATE POLICY "party_write_receipts_tenant_isolation" ON "party_write_receipts"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
