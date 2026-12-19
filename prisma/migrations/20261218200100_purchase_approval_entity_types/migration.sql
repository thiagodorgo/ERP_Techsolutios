-- B-FROTA-COMPRAS fatias (b)/(c), EMENDA 18/12 — amplia o tipo fechado da fila durável de aprovações com a cotação
-- (`purchase_quote`) e o pedido de compra (`purchase_order`). Mesmo molde de 20261203020000_grant_legacy_archive_promotion
-- (DROP/ADD do CHECK). Aditiva: nenhum valor antes aceito deixa de ser aceito; nenhuma linha muda.
--
-- Rollback manual (só se não houver pendência dos tipos novos; com backup):
--   ALTER TABLE "operational_approvals" DROP CONSTRAINT "operational_approvals_entity_type_check";
--   ALTER TABLE "operational_approvals" ADD CONSTRAINT "operational_approvals_entity_type_check"
--     CHECK ("entity_type" IN ('work_order', 'checklist_run', 'evidence', 'legacy_archive_export', 'legacy_archive_promotion'));
BEGIN;

ALTER TABLE "operational_approvals"
  DROP CONSTRAINT "operational_approvals_entity_type_check";

ALTER TABLE "operational_approvals"
  ADD CONSTRAINT "operational_approvals_entity_type_check"
  CHECK ("entity_type" IN ('work_order', 'checklist_run', 'evidence', 'legacy_archive_export', 'legacy_archive_promotion', 'purchase_quote', 'purchase_order'));

COMMIT;
