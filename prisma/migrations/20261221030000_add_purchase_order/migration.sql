-- B-FROTA-COMPRAS fatia (c1): pedido, itens e estruturas aditivas de recebimento.
-- A c1 não expõe a operação posterior; sua regra financeira permanece fora desta entrega.
-- Rollback manual: DROP TABLE em ordem receipt_items, receipts, order_items, orders.
BEGIN;

CREATE TABLE "purchase_orders" (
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
  "requested_by" UUID NOT NULL,
  "submitted_at" TIMESTAMPTZ(6),
  "decided_at" TIMESTAMPTZ(6),
  "ordered_at" TIMESTAMPTZ(6),
  "canceled_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "purchase_orders_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "purchase_orders_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "purchase_orders_status_check" CHECK ("status" IN ('draft', 'submitted', 'approved', 'rejected', 'ordered', 'canceled')),
  CONSTRAINT "purchase_orders_title_check" CHECK (char_length(btrim("title")) BETWEEN 1 AND 200),
  CONSTRAINT "purchase_orders_decision_linked_check" CHECK ("status" NOT IN ('approved', 'rejected', 'ordered') OR "approval_id" IS NOT NULL),
  CONSTRAINT "purchase_orders_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "purchase_orders_tenant_supplier_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "purchase_orders_tenant_vehicle_fkey" FOREIGN KEY ("tenant_id", "vehicle_id") REFERENCES "vehicles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "purchase_orders_tenant_yard_fkey" FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "purchase_orders_tenant_approval_fkey" FOREIGN KEY ("tenant_id", "approval_id") REFERENCES "operational_approvals"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "purchase_orders_tenant_requested_by_fkey" FOREIGN KEY ("tenant_id", "requested_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "purchase_orders_tenant_id_status_created_at_idx" ON "purchase_orders" ("tenant_id", "status", "created_at" DESC);
CREATE INDEX "purchase_orders_tenant_id_supplier_id_idx" ON "purchase_orders" ("tenant_id", "supplier_id");
CREATE INDEX "purchase_orders_tenant_id_vehicle_id_idx" ON "purchase_orders" ("tenant_id", "vehicle_id");
CREATE INDEX "purchase_orders_tenant_id_yard_id_idx" ON "purchase_orders" ("tenant_id", "yard_id");

CREATE TABLE "purchase_order_items" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "purchase_order_id" UUID NOT NULL,
  "position" INTEGER NOT NULL,
  "inventory_item_id" UUID,
  "description" TEXT NOT NULL,
  "part_number" TEXT,
  "quantity" DECIMAL(10,3) NOT NULL,
  "unit_value" DECIMAL(12,2) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "purchase_order_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "purchase_order_items_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "purchase_order_items_tenant_id_purchase_order_id_position_key" UNIQUE ("tenant_id", "purchase_order_id", "position"),
  CONSTRAINT "purchase_order_items_position_check" CHECK ("position" >= 1),
  CONSTRAINT "purchase_order_items_quantity_check" CHECK ("quantity" > 0),
  CONSTRAINT "purchase_order_items_unit_value_check" CHECK ("unit_value" >= 0),
  CONSTRAINT "purchase_order_items_description_check" CHECK (char_length(btrim("description")) BETWEEN 1 AND 300),
  CONSTRAINT "purchase_order_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "purchase_order_items_tenant_order_fkey" FOREIGN KEY ("tenant_id", "purchase_order_id") REFERENCES "purchase_orders"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "purchase_order_items_tenant_inventory_item_fkey" FOREIGN KEY ("tenant_id", "inventory_item_id") REFERENCES "inventory_items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "purchase_order_items_tenant_id_part_number_idx" ON "purchase_order_items" ("tenant_id", "part_number");

CREATE TABLE "purchase_order_receipts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "purchase_order_id" UUID NOT NULL,
  "client_action_id" UUID NOT NULL,
  "nf_number" TEXT,
  "nf_series" TEXT,
  "received_at" TIMESTAMPTZ(6) NOT NULL,
  "received_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "purchase_order_receipts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "purchase_order_receipts_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "purchase_order_receipts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "purchase_order_receipts_tenant_order_fkey" FOREIGN KEY ("tenant_id", "purchase_order_id") REFERENCES "purchase_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "purchase_order_receipts_tenant_received_by_fkey" FOREIGN KEY ("tenant_id", "received_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "purchase_order_receipts_idempotency_key" ON "purchase_order_receipts" ("tenant_id", "purchase_order_id", "client_action_id");

CREATE TABLE "purchase_order_receipt_items" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "receipt_id" UUID NOT NULL,
  "purchase_order_item_id" UUID NOT NULL,
  "quantity" DECIMAL(10,3) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "purchase_order_receipt_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "purchase_order_receipt_items_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "purchase_order_receipt_items_tenant_id_receipt_id_purchase_order_item_id_key" UNIQUE ("tenant_id", "receipt_id", "purchase_order_item_id"),
  CONSTRAINT "purchase_order_receipt_items_quantity_check" CHECK ("quantity" > 0),
  CONSTRAINT "purchase_order_receipt_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "purchase_order_receipt_items_tenant_receipt_fkey" FOREIGN KEY ("tenant_id", "receipt_id") REFERENCES "purchase_order_receipts"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "purchase_order_receipt_items_tenant_order_item_fkey" FOREIGN KEY ("tenant_id", "purchase_order_item_id") REFERENCES "purchase_order_items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

ALTER TABLE "purchase_orders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "purchase_orders" FORCE ROW LEVEL SECURITY;
CREATE POLICY "purchase_orders_tenant_isolation" ON "purchase_orders" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER TABLE "purchase_order_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "purchase_order_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY "purchase_order_items_tenant_isolation" ON "purchase_order_items" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER TABLE "purchase_order_receipts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "purchase_order_receipts" FORCE ROW LEVEL SECURITY;
CREATE POLICY "purchase_order_receipts_tenant_isolation" ON "purchase_order_receipts" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER TABLE "purchase_order_receipt_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "purchase_order_receipt_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY "purchase_order_receipt_items_tenant_isolation" ON "purchase_order_receipt_items" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
