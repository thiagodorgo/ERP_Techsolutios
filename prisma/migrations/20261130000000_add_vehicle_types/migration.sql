-- B-LEG-M12-06 (D-MIG-TIPOS-VEICULO-A-E-B) — tabela "vehicle_types": cadastro editável de tipos de
-- veículo, cada tipo apontando para uma categoria FIXA do ERP (MOTORCYCLE|CAR|TRUCK). Espelha o padrão
-- do tags: PK uuid, @@unique([tenant_id,id]) e ([tenant_id,name]) (chave natural — 409 duplicate_name),
-- timestamptz, FK tenant Restrict, RLS ENABLE+FORCE + policy em app.current_tenant_id. Aditivo.
--
-- Rollback:
--   DROP TABLE IF EXISTS "vehicle_types" CASCADE;

BEGIN;

CREATE TABLE "vehicle_types" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "description" TEXT,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_by" UUID,
  "updated_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "vehicle_types_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "vehicle_types_tenant_id_id_key" ON "vehicle_types"("tenant_id", "id");
CREATE UNIQUE INDEX "vehicle_types_tenant_id_name_key" ON "vehicle_types"("tenant_id", "name");
CREATE INDEX "vehicle_types_tenant_id_is_active_idx" ON "vehicle_types"("tenant_id", "is_active");
CREATE INDEX "vehicle_types_tenant_id_category_idx" ON "vehicle_types"("tenant_id", "category");
CREATE INDEX "vehicle_types_tenant_id_created_at_idx" ON "vehicle_types"("tenant_id", "created_at");

ALTER TABLE "vehicle_types"
  ADD CONSTRAINT "vehicle_types_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "vehicle_types" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "vehicle_types" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "vehicle_types_tenant_isolation" ON "vehicle_types";
CREATE POLICY "vehicle_types_tenant_isolation" ON "vehicle_types"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;