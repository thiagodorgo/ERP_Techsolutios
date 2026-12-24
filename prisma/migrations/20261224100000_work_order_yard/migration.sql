-- B-REQUISITOS-DE-CRIACAO (F1) — a OS ganha pátio responsável próprio.
-- Só acrescenta: uma coluna vazia, a chave para o pátio da mesma organização e o índice da leitura por pátio.
-- Nenhuma OS existente muda: sem valor aqui, vale o pátio padrão da unidade do órgão, como antes.
-- Volta (mesma transação):
--   DROP INDEX "work_orders_tenant_id_yard_id_idx";
--   ALTER TABLE "work_orders" DROP CONSTRAINT "work_orders_tenant_id_yard_id_fkey";
--   ALTER TABLE "work_orders" DROP COLUMN "yard_id";
BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE "work_orders" ADD COLUMN "yard_id" UUID;
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_tenant_id_yard_id_fkey"
  FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "work_orders_tenant_id_yard_id_idx" ON "work_orders" ("tenant_id", "yard_id");
COMMIT;
