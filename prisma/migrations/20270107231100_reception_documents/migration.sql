-- Volta operacional: reverta o servidor antes de remover o acesso à tabela.
-- Preserve as conferências para auditoria.
BEGIN;

CREATE TABLE "reception_document_confirmations" (
  "tenant_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "checked_by" UUID NOT NULL,
  "checked_at" TIMESTAMPTZ(6) NOT NULL,
  "version" INTEGER NOT NULL,
  "crlv_paper" BOOLEAN NOT NULL,
  "trv_paper" BOOLEAN NOT NULL,
  "crlv_present" BOOLEAN NOT NULL,
  "trv_present" BOOLEAN NOT NULL,
  CONSTRAINT "reception_document_confirmations_pkey" PRIMARY KEY ("tenant_id", "process_id"),
  CONSTRAINT "reception_document_confirmations_tenant_fk" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "reception_document_confirmations_process_fk" FOREIGN KEY ("tenant_id", "process_id")
    REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "reception_document_confirmations_author_fk" FOREIGN KEY ("tenant_id", "checked_by")
    REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "reception_document_confirmations_version_ck" CHECK ("version" > 0),
  CONSTRAINT "reception_document_confirmations_paper_ck"
    CHECK ((NOT "crlv_paper" OR "crlv_present") AND (NOT "trv_paper" OR "trv_present"))
);

ALTER TABLE "reception_document_confirmations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "reception_document_confirmations" FORCE ROW LEVEL SECURITY;
CREATE POLICY "reception_document_confirmations_tenant_isolation" ON "reception_document_confirmations"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
