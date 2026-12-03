-- B-LEG-M12-08 — cadastros de classificação financeira: centros de custo (tenant-scoped) e
-- classificações financeiras (origem/histórico; tenant_id NULL = catálogo global "empresa 1" do
-- velho, comum a todas as organizações). As colunas cost_center_id/financial_category_id de
-- financial_titles passam a referenciar os cadastros; category (String?) continua como snapshot/fallback.
--
-- Rollback:
--   ALTER TABLE "financial_titles"
--     DROP CONSTRAINT IF EXISTS "financial_titles_financial_category_id_fkey",
--     DROP CONSTRAINT IF EXISTS "financial_titles_tenant_id_cost_center_id_fkey",
--     DROP COLUMN IF EXISTS "financial_category_id",
--     DROP COLUMN IF EXISTS "cost_center_id";
--   DROP TABLE IF EXISTS "financial_categories" CASCADE;
--   DROP TABLE IF EXISTS "cost_centers" CASCADE;

BEGIN;

CREATE TABLE "cost_centers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_by" UUID,
  "updated_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "cost_centers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "cost_centers_tenant_id_id_key" ON "cost_centers"("tenant_id", "id");
CREATE UNIQUE INDEX "cost_centers_tenant_id_name_key" ON "cost_centers"("tenant_id", "name");
CREATE INDEX "cost_centers_tenant_id_is_active_idx" ON "cost_centers"("tenant_id", "is_active");
CREATE INDEX "cost_centers_tenant_id_created_at_idx" ON "cost_centers"("tenant_id", "created_at");

ALTER TABLE "cost_centers"
  ADD CONSTRAINT "cost_centers_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "cost_centers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "cost_centers" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "cost_centers_tenant_isolation" ON "cost_centers";
CREATE POLICY "cost_centers_tenant_isolation" ON "cost_centers"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

CREATE TABLE "financial_categories" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID,
  "kind" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_by" UUID,
  "updated_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "financial_categories_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "financial_categories_tenant_id_kind_is_active_idx" ON "financial_categories"("tenant_id", "kind", "is_active");
CREATE INDEX "financial_categories_tenant_id_created_at_idx" ON "financial_categories"("tenant_id", "created_at");

ALTER TABLE "financial_categories"
  ADD CONSTRAINT "financial_categories_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "financial_categories" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "financial_categories" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "financial_categories_scope_isolation" ON "financial_categories";
CREATE POLICY "financial_categories_scope_isolation" ON "financial_categories"
  USING (tenant_id IS NULL OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "financial_titles" ADD COLUMN "cost_center_id" UUID;
ALTER TABLE "financial_titles" ADD COLUMN "financial_category_id" UUID;

CREATE INDEX "financial_titles_tenant_id_cost_center_id_idx" ON "financial_titles"("tenant_id", "cost_center_id");
CREATE INDEX "financial_titles_tenant_id_financial_category_id_idx" ON "financial_titles"("tenant_id", "financial_category_id");

ALTER TABLE "financial_titles"
  ADD CONSTRAINT "financial_titles_tenant_id_cost_center_id_fkey"
  FOREIGN KEY ("tenant_id", "cost_center_id") REFERENCES "cost_centers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "financial_titles"
  ADD CONSTRAINT "financial_titles_financial_category_id_fkey"
  FOREIGN KEY ("financial_category_id") REFERENCES "financial_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;