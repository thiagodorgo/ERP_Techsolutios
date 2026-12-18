-- B-FROTA-COMPRAS fatia (a) — fornecedor tipado da manutenção + oficina ligada ao cadastro de fornecedor.
-- ALTER ADITIVA sobre tabelas já existentes (suppliers, maintenance_orders). NÃO cria tabela, NÃO altera tipo
-- de coluna existente, NÃO converte `suppliers.category` (texto livre segue compatível — errata E-CRIT-01: sem
-- enum nem CHECK de categoria). As duas tabelas já têm ENABLE/FORCE ROW LEVEL SECURITY e política de isolamento
-- por tenant; as colunas novas herdam a RLS da linha — nenhuma política nova.
--
-- (1) suppliers.is_workshop — marca o fornecedor como oficina. BOOLEAN NOT NULL DEFAULT false: o default faz o
--     backfill correto das linhas existentes (nenhum fornecedor legado vira oficina sem ato explícito).
-- (2) suppliers.workshop_specialties — especialidades da oficina, lista de texto. TEXT[] NOT NULL DEFAULT '{}'.
-- (3) maintenance_orders.supplier_id — fornecedor TIPADO da manutenção. NULLABLE (legado fica NULL; o texto
--     `supplier` permanece como rótulo). FK COMPOSTA (tenant_id, supplier_id) -> suppliers(tenant_id, id)
--     ON DELETE RESTRICT (mesmo desenho de fuel_logs.supplier_id): só referencia fornecedor do MESMO tenant;
--     com supplier_id NULL a FK (MATCH SIMPLE) não é checada. Índice com tenant_id primeiro.
--
-- Rollback manual (ordem reversa; up-only por política — DROP só em rollback manual, com backup):
--   DROP INDEX IF EXISTS "maintenance_orders_tenant_id_supplier_id_idx";
--   ALTER TABLE "maintenance_orders" DROP CONSTRAINT IF EXISTS "maintenance_orders_tenant_id_supplier_id_fkey";
--   ALTER TABLE "maintenance_orders" DROP COLUMN IF EXISTS "supplier_id";
--   ALTER TABLE "suppliers" DROP COLUMN IF EXISTS "workshop_specialties";
--   ALTER TABLE "suppliers" DROP COLUMN IF EXISTS "is_workshop";
BEGIN;

ALTER TABLE "suppliers" ADD COLUMN "is_workshop" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "suppliers" ADD COLUMN "workshop_specialties" TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE "maintenance_orders" ADD COLUMN "supplier_id" UUID;

ALTER TABLE "maintenance_orders"
  ADD CONSTRAINT "maintenance_orders_tenant_id_supplier_id_fkey"
  FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "maintenance_orders_tenant_id_supplier_id_idx"
  ON "maintenance_orders"("tenant_id", "supplier_id");

COMMIT;
