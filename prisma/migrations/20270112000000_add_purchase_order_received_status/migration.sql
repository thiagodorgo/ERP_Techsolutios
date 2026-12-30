-- B-FROTA-COMPRAS fatia (c2): o recebimento parcial move o pedido para o estado `received`.
-- Droga e readição do CHECK de status da tabela já criada pela 20261221210000_add_purchase_order
-- (que está na origin/main e não pode ser editada). Aditivo e transacional; rollback comentado.
-- Rollback manual: voltar o CHECK à lista sem 'received'.
BEGIN;

ALTER TABLE "purchase_orders" DROP CONSTRAINT "purchase_orders_status_check";
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_status_check"
  CHECK ("status" IN ('draft', 'submitted', 'approved', 'rejected', 'ordered', 'received', 'canceled'));

COMMIT;