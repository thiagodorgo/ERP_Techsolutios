-- B-LEG-M01-10 — Cadastro de Pátios completo: campos fiscais/bancários/contato/responsável/coordenadas em
-- "yards" (ADITIVOS e opcionais — nenhuma coluna existente muda, nenhuma é removida) + as tabelas novas
-- "yard_price_sheets" e "yard_price_sheet_items" (Planilha de Custos do pátio, paridade com patios_planilha
-- do velho: por pátio e tipo de veículo, itens com Valor OU Percentual). Só DADO cadastral — o motor de
-- preços que consome estes itens é M03 (não duplicado aqui). Segredos do gateway velho (pa_s2p_*,
-- pa_url_cameras) NÃO entram — só acervo (M14).
-- Nenhuma concessão de privilégio neste arquivo (o papel de execução recebe pelo privilégio padrão do migrador).
-- RLS ENABLE + FORCE + política por organização nas DUAS tabelas novas.
-- Rollback: ALTER TABLE "yards" DROP COLUMN ... (25 colunas) + DROP TABLE "yard_price_sheet_items",
-- "yard_price_sheets" (políticas, índices e FKs caem junto).

BEGIN;

ALTER TABLE "yards"
  ADD COLUMN "document" TEXT,
  ADD COLUMN "legal_name" TEXT,
  ADD COLUMN "trade_name" TEXT,
  ADD COLUMN "city_ibge_code" TEXT,
  ADD COLUMN "street" TEXT,
  ADD COLUMN "address_number" TEXT,
  ADD COLUMN "address_complement" TEXT,
  ADD COLUMN "address_neighborhood" TEXT,
  ADD COLUMN "address_city" TEXT,
  ADD COLUMN "address_state" TEXT,
  ADD COLUMN "zip_code" TEXT,
  ADD COLUMN "phone" TEXT,
  ADD COLUMN "email" TEXT,
  ADD COLUMN "manager_name" TEXT,
  ADD COLUMN "manager_document" TEXT,
  ADD COLUMN "police_station_id" UUID,
  ADD COLUMN "financial_account_id" UUID,
  ADD COLUMN "bank_code" TEXT,
  ADD COLUMN "bank_agency" TEXT,
  ADD COLUMN "bank_agency_digit" TEXT,
  ADD COLUMN "bank_account" TEXT,
  ADD COLUMN "bank_account_digit" TEXT,
  ADD COLUMN "bank_account_type" TEXT,
  ADD COLUMN "latitude" DECIMAL(10,7),
  ADD COLUMN "longitude" DECIMAL(10,7);

ALTER TABLE "yards"
  ADD CONSTRAINT "yards_tenant_id_police_station_id_fkey"
  FOREIGN KEY ("tenant_id", "police_station_id") REFERENCES "pois"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "yards"
  ADD CONSTRAINT "yards_tenant_id_financial_account_id_fkey"
  FOREIGN KEY ("tenant_id", "financial_account_id") REFERENCES "financial_accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "yard_price_sheets" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "yard_id" UUID NOT NULL,
    "vehicle_category" TEXT NOT NULL,
    "created_by" UUID,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "yard_price_sheets_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "yard_price_sheets_tenant_id_id_key"
  ON "yard_price_sheets"("tenant_id", "id");
CREATE UNIQUE INDEX "yard_price_sheets_tenant_id_yard_id_vehicle_category_key"
  ON "yard_price_sheets"("tenant_id", "yard_id", "vehicle_category");
CREATE INDEX "yard_price_sheets_tenant_id_yard_id_idx"
  ON "yard_price_sheets"("tenant_id", "yard_id");

ALTER TABLE "yard_price_sheets"
  ADD CONSTRAINT "yard_price_sheets_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "yard_price_sheets"
  ADD CONSTRAINT "yard_price_sheets_tenant_id_yard_id_fkey"
  FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "yard_price_sheet_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "yard_price_sheet_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "pricing_mode" TEXT NOT NULL,
    "value" DECIMAL(12,2) NOT NULL,
    "created_by" UUID,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "yard_price_sheet_items_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "yard_price_sheet_items_tenant_id_id_key"
  ON "yard_price_sheet_items"("tenant_id", "id");
CREATE UNIQUE INDEX "yard_price_sheet_items_tenant_id_yard_price_sheet_id_name_key"
  ON "yard_price_sheet_items"("tenant_id", "yard_price_sheet_id", "name");

ALTER TABLE "yard_price_sheet_items"
  ADD CONSTRAINT "yard_price_sheet_items_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "yard_price_sheet_items"
  ADD CONSTRAINT "yard_price_sheet_items_tenant_id_yard_price_sheet_id_fkey"
  FOREIGN KEY ("tenant_id", "yard_price_sheet_id") REFERENCES "yard_price_sheets"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "yard_price_sheets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "yard_price_sheets" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "yard_price_sheets_tenant_isolation" ON "yard_price_sheets";
CREATE POLICY "yard_price_sheets_tenant_isolation" ON "yard_price_sheets"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "yard_price_sheet_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "yard_price_sheet_items" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "yard_price_sheet_items_tenant_isolation" ON "yard_price_sheet_items";
CREATE POLICY "yard_price_sheet_items_tenant_isolation" ON "yard_price_sheet_items"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;