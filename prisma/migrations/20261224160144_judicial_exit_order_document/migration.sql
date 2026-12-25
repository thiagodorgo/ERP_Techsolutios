-- B-SAIDA-JUDICIAL-MANDADO — a saída judicial guarda o MANDADO da ordem: anexo desta passagem (custody_document),
-- guardado e não apagado. A coluna aceita vazio: a tabela não é alteravel e nenhuma linha antiga muda (saída antiga
-- fica "sem mandado anexado, antes da regra"). Quem obriga o mandado é o servidor; o banco garante a ligação
-- composta e restritiva — o anexo que sustenta o ato não se apaga.
-- Rollback (mesma transação):
--   DROP INDEX "process_exits_tenant_id_order_document_id_idx";
--   ALTER TABLE "process_exits" DROP CONSTRAINT "process_exits_order_document_fkey";
--   ALTER TABLE "process_exits" DROP COLUMN "order_document_id";
BEGIN;
ALTER TABLE "process_exits" ADD COLUMN "order_document_id" UUID;
ALTER TABLE "process_exits" ADD CONSTRAINT "process_exits_order_document_fkey"
  FOREIGN KEY ("tenant_id", "order_document_id") REFERENCES "attachments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "process_exits_tenant_id_order_document_id_idx" ON "process_exits"("tenant_id", "order_document_id");
COMMIT;