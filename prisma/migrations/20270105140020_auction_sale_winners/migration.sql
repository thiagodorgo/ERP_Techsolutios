-- Rollback (apaga os dados da tabela; preservar os registros antes de executar):
--   DROP TABLE "auction_sale_winners";
BEGIN;
CREATE TABLE "auction_sale_winners" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "sale_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "document_type" TEXT NOT NULL,
  "document_number" TEXT NOT NULL,
  "recorded_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "auction_sale_winners_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "auction_sale_winners_sale_fkey" FOREIGN KEY ("tenant_id", "sale_id") REFERENCES "auction_attempts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "auction_sale_winners_tenant_sale_key" ON "auction_sale_winners"("tenant_id", "sale_id");
ALTER TABLE "auction_sale_winners" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "auction_sale_winners" FORCE ROW LEVEL SECURITY;
CREATE POLICY "auction_sale_winners_tenant_isolation" ON "auction_sale_winners"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
COMMIT;
