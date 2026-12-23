-- B-LEG-M12-03 (decisão 3 = recomendação A; decisão 10 = recomendação A) — tabela "document_types":
-- cadastro de formas de pagamento (tipo_docto do velho), cada forma apontando para UM dos 6 meios fixos
-- do ERP (cash|pix|boleto|card|transfer|check — app-validado). Espelha o padrão do vehicle_types: PK
-- uuid, @@unique([tenant_id,id]) e ([tenant_id,short_name]) (chave natural — 409 duplicate_short_name),
-- timestamptz, FK tenant Restrict, RLS ENABLE+FORCE + policy em app.current_tenant_id. Aditivo.
--
-- Rollback:
--   DROP TABLE IF EXISTS "document_types" CASCADE;

BEGIN;

CREATE TABLE "document_types" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "code" INTEGER,
  "name" TEXT NOT NULL,
  "short_name" TEXT NOT NULL,
  "payment_method" TEXT NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_by" UUID,
  "updated_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "document_types_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "document_types_tenant_id_id_key" ON "document_types"("tenant_id", "id");
CREATE UNIQUE INDEX "document_types_tenant_id_short_name_key" ON "document_types"("tenant_id", "short_name");
CREATE INDEX "document_types_tenant_id_is_active_idx" ON "document_types"("tenant_id", "is_active");
CREATE INDEX "document_types_tenant_id_payment_method_idx" ON "document_types"("tenant_id", "payment_method");
CREATE INDEX "document_types_tenant_id_created_at_idx" ON "document_types"("tenant_id", "created_at");

ALTER TABLE "document_types"
  ADD CONSTRAINT "document_types_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "document_types" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "document_types" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "document_types_tenant_isolation" ON "document_types";
CREATE POLICY "document_types_tenant_isolation" ON "document_types"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
