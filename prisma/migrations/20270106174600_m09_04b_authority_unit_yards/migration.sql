-- Vinculo administrativo explicito; sem backfill.
-- Rollback manual (descarta os vinculos gravados; preservar os dados antes):
-- DROP POLICY IF EXISTS "authority_unit_yards_tenant_isolation" ON "authority_unit_yards";
-- DROP TABLE "authority_unit_yards";
BEGIN;
CREATE TABLE "authority_unit_yards" (
  "tenant_id" UUID NOT NULL,
  "unit_id" UUID NOT NULL,
  "yard_id" UUID NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_by" UUID,
  "updated_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "authority_unit_yards_tenant_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "authority_units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "authority_unit_yards_tenant_yard_fkey" FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "authority_unit_yards_tenant_unit_yard_key" ON "authority_unit_yards"("tenant_id", "unit_id", "yard_id");
CREATE INDEX "authority_unit_yards_tenant_yard_idx" ON "authority_unit_yards"("tenant_id", "yard_id");
ALTER TABLE "authority_unit_yards" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "authority_unit_yards" FORCE ROW LEVEL SECURITY;
CREATE POLICY "authority_unit_yards_tenant_isolation"
  ON "authority_unit_yards"
  USING ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid)
  WITH CHECK ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid);
COMMIT;
