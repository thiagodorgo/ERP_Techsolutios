-- B-FROTA-COMPRAS fatia (b) — cotação de compra (quadro comparativo) com aprovação pela esteira durável
-- `operational_approvals` (entity_type = 'purchase_quote'; o CHECK do tipo é ampliado na migração seguinte).
-- ADITIVA: só CREATE TABLE/INDEX/POLICY e INSERT de chave de catálogo. Nada existente é alterado nem apagado.
--
-- (1) purchase_quotes — cabeçalho. FKs COMPOSTAS tenant-first RESTRICT (fornecedor, viatura, pátio, pendência de
--     aprovação, solicitante): só referencia registro da MESMA organização. Dinheiro congelado Decimal(12,2).
--     CHECK: estado fechado; aprovada => total congelado; pendente/decidida => pendência vinculada.
-- (2) purchase_quote_items — linhas. FK composta para a cotação ON DELETE CASCADE; item de estoque opcional RESTRICT.
--     Quantidade Decimal(10,3) > 0; valor unitário Decimal(12,2) >= 0.
-- (3) ENABLE + FORCE ROW LEVEL SECURITY e política de isolamento por `app.current_tenant_id` nas duas tabelas.
-- (4) chaves `purchase_quotes:read|create|approve` — nascem catalog-only (born-blocked): existem em `permissions`,
--     SEM grão por papel (nenhum INSERT em role_permissions). Idempotente (ON CONFLICT DO NOTHING).
--
-- Rollback manual (ordem reversa; up-only por política — DROP só em rollback manual, com backup):
--   DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE key IN ('purchase_quotes:read', 'purchase_quotes:create', 'purchase_quotes:approve'));
--   DELETE FROM permissions WHERE key IN ('purchase_quotes:read', 'purchase_quotes:create', 'purchase_quotes:approve');
--   DROP TABLE IF EXISTS "purchase_quote_items";
--   DROP TABLE IF EXISTS "purchase_quotes";
BEGIN;

CREATE TABLE "purchase_quotes" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "supplier_id" UUID NOT NULL,
  "supplier_name" TEXT,
  "vehicle_id" UUID,
  "yard_id" UUID,
  "title" TEXT NOT NULL,
  "notes" TEXT,
  "status" TEXT NOT NULL DEFAULT 'draft',
  "approval_id" UUID,
  "frozen_total" DECIMAL(12,2),
  "frozen_at" TIMESTAMPTZ(6),
  "requested_by" UUID NOT NULL,
  "submitted_at" TIMESTAMPTZ(6),
  "decided_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "purchase_quotes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "purchase_quotes_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "purchase_quotes_status_check" CHECK ("status" IN ('draft', 'submitted', 'approved', 'rejected', 'void')),
  CONSTRAINT "purchase_quotes_title_check" CHECK (char_length(btrim("title")) BETWEEN 1 AND 200),
  CONSTRAINT "purchase_quotes_frozen_total_check" CHECK ("frozen_total" IS NULL OR "frozen_total" >= 0),
  CONSTRAINT "purchase_quotes_approved_frozen_check" CHECK ("status" <> 'approved' OR ("frozen_total" IS NOT NULL AND "frozen_at" IS NOT NULL)),
  CONSTRAINT "purchase_quotes_decision_linked_check" CHECK ("status" NOT IN ('approved', 'rejected') OR "approval_id" IS NOT NULL),
  CONSTRAINT "purchase_quotes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "purchase_quotes_tenant_supplier_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "purchase_quotes_tenant_vehicle_fkey" FOREIGN KEY ("tenant_id", "vehicle_id") REFERENCES "vehicles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "purchase_quotes_tenant_yard_fkey" FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "purchase_quotes_tenant_approval_fkey" FOREIGN KEY ("tenant_id", "approval_id") REFERENCES "operational_approvals"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "purchase_quotes_tenant_requested_by_fkey" FOREIGN KEY ("tenant_id", "requested_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "purchase_quotes_tenant_id_status_created_at_idx" ON "purchase_quotes" ("tenant_id", "status", "created_at" DESC);
CREATE INDEX "purchase_quotes_tenant_id_supplier_id_idx" ON "purchase_quotes" ("tenant_id", "supplier_id");
CREATE INDEX "purchase_quotes_tenant_id_vehicle_id_idx" ON "purchase_quotes" ("tenant_id", "vehicle_id");
CREATE INDEX "purchase_quotes_tenant_id_yard_id_idx" ON "purchase_quotes" ("tenant_id", "yard_id");

CREATE TABLE "purchase_quote_items" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "purchase_quote_id" UUID NOT NULL,
  "position" INTEGER NOT NULL,
  "inventory_item_id" UUID,
  "description" TEXT NOT NULL,
  "part_number" TEXT,
  "quantity" DECIMAL(10,3) NOT NULL,
  "unit_value" DECIMAL(12,2) NOT NULL,
  "frozen_unit_price" DECIMAL(12,2),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "purchase_quote_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "purchase_quote_items_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "purchase_quote_items_tenant_id_purchase_quote_id_position_key" UNIQUE ("tenant_id", "purchase_quote_id", "position"),
  CONSTRAINT "purchase_quote_items_position_check" CHECK ("position" >= 1),
  CONSTRAINT "purchase_quote_items_quantity_check" CHECK ("quantity" > 0),
  CONSTRAINT "purchase_quote_items_unit_value_check" CHECK ("unit_value" >= 0),
  CONSTRAINT "purchase_quote_items_frozen_unit_price_check" CHECK ("frozen_unit_price" IS NULL OR "frozen_unit_price" >= 0),
  CONSTRAINT "purchase_quote_items_description_check" CHECK (char_length(btrim("description")) BETWEEN 1 AND 300),
  CONSTRAINT "purchase_quote_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "purchase_quote_items_tenant_quote_fkey" FOREIGN KEY ("tenant_id", "purchase_quote_id") REFERENCES "purchase_quotes"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "purchase_quote_items_tenant_inventory_item_fkey" FOREIGN KEY ("tenant_id", "inventory_item_id") REFERENCES "inventory_items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "purchase_quote_items_tenant_id_part_number_idx" ON "purchase_quote_items" ("tenant_id", "part_number");

ALTER TABLE "purchase_quotes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "purchase_quotes" FORCE ROW LEVEL SECURITY;
CREATE POLICY "purchase_quotes_tenant_isolation" ON "purchase_quotes"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "purchase_quote_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "purchase_quote_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY "purchase_quote_items_tenant_isolation" ON "purchase_quote_items"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

INSERT INTO permissions (key, description) VALUES
  ('purchase_quotes:read', 'Consultar cotações de compra e o quadro comparativo.'),
  ('purchase_quotes:create', 'Criar, editar, enviar para aprovação e anular cotações de compra.'),
  ('purchase_quotes:approve', 'Aprovar ou rejeitar cotação de compra enviada por outra pessoa.')
ON CONFLICT (key) DO NOTHING;

COMMIT;
