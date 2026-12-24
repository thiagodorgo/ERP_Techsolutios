-- B-SAIDA-SEM-AUTORIZACAO (1ª entrega) — o ato de saída para outro destino guarda QUAL documento o autorizou, o que ele é, o
-- número, quem mandou (ou a delegacia) e o motivo escrito quando quem conferiu o sistema antigo é quem autoriza.
-- Todas as colunas aceitam vazio: a tabela não aceita alteração e nenhuma linha antiga muda. Quem obriga o documento é o
-- servidor; a regra do banco confere a forma de quem o declara. A ligação com o anexo é composta e restritiva.
-- Rollback (mesma transação):
--   DROP INDEX "process_exits_tenant_id_authorization_document_id_idx";
--   ALTER TABLE "process_exits" DROP CONSTRAINT "process_exits_authorization_document_fkey", DROP CONSTRAINT "process_exits_authorization_form_ck";
--   ALTER TABLE "process_exits" DROP COLUMN "authorization_document_id", DROP COLUMN "authorization_document_kind", DROP COLUMN "authorization_reference", DROP COLUMN "authorization_issuer_name", DROP COLUMN "authorization_issuer_body", DROP COLUMN "same_person_reason";
BEGIN;
ALTER TABLE "process_exits"
  ADD COLUMN "authorization_document_id" UUID,
  ADD COLUMN "authorization_document_kind" TEXT,
  ADD COLUMN "authorization_reference" TEXT,
  ADD COLUMN "authorization_issuer_name" TEXT,
  ADD COLUMN "authorization_issuer_body" TEXT,
  ADD COLUMN "same_person_reason" TEXT;
ALTER TABLE "process_exits" ADD CONSTRAINT "process_exits_authorization_form_ck" CHECK (CASE
  WHEN "authorization_document_kind" IS NULL THEN "authorization_document_id" IS NULL AND "authorization_reference" IS NULL
    AND "authorization_issuer_name" IS NULL AND "authorization_issuer_body" IS NULL AND "same_person_reason" IS NULL
  WHEN "authorization_document_kind" = 'RELEASE_DOCUMENT' THEN "authorization_document_id" IS NOT NULL AND "authorization_reference" IS NOT NULL
    AND "authorization_issuer_name" IS NULL AND "authorization_issuer_body" IS NULL AND "destination_type" <> 'THEFT_REPORT'
  WHEN "authorization_document_kind" = 'WRITTEN_ORDER' THEN "authorization_document_id" IS NOT NULL AND "authorization_reference" IS NOT NULL
    AND "authorization_issuer_name" IS NOT NULL AND "authorization_issuer_body" IS NOT NULL AND "destination_type" <> 'THEFT_REPORT'
  WHEN "authorization_document_kind" = 'POLICE_REPORT' THEN "authorization_document_id" IS NOT NULL AND "authorization_reference" IS NOT NULL
    AND "authorization_issuer_name" IS NULL AND "authorization_issuer_body" IS NOT NULL AND "destination_type" = 'THEFT_REPORT'
  ELSE false END);
ALTER TABLE "process_exits" ADD CONSTRAINT "process_exits_authorization_document_fkey" FOREIGN KEY ("tenant_id", "authorization_document_id") REFERENCES "attachments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "process_exits_tenant_id_authorization_document_id_idx" ON "process_exits"("tenant_id", "authorization_document_id");
COMMIT;
