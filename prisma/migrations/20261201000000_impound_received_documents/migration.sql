-- B-LEG-M01-08 — Ofícios/documentos RECEBIDOS pelo processo de custódia (paridade com "Ofícios recebidos" do sistema
-- anterior: data, descrição e arquivo; incluir, ver e excluir). Tabela NOVA e aditiva: "impound_received_documents".
-- Nenhuma tabela existente muda. Nenhuma concessão de privilégio neste arquivo: o papel de execução recebe a tabela
-- pelo privilégio padrão do migrador (scripts/db-runtime-role.sh).
--
-- Excluir NÃO apaga: a linha é ANULADA (voided_at + voided_by + void_reason) e some só da lista padrão. O CHECK de
-- coerência impede anulação sem motivo e motivo sem anulação. O arquivo do ofício é um Attachment polimórfico
-- (entity_type 'impound_received_document'), gravado pelo portão único de upload (conteúdo verificado).
-- Datas de negócio (received_on, response_due_on) em DATE = dia de São Paulo.
-- RLS ENABLE + FORCE + política por organização. tenant_id 1º em todo índice.
-- Rollback: DROP TABLE IF EXISTS "impound_received_documents"; (política, índices, FKs e CHECKs caem junto).

BEGIN;

CREATE TABLE "impound_received_documents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "process_id" UUID NOT NULL,
    "received_on" DATE NOT NULL,
    "description" TEXT NOT NULL,
    "sender" TEXT,
    "response_due_on" DATE,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "voided_at" TIMESTAMPTZ(6),
    "voided_by" UUID,
    "void_reason" TEXT,
    CONSTRAINT "impound_received_documents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "impound_received_documents_description_chk" CHECK (char_length("description") BETWEEN 1 AND 1000),
    CONSTRAINT "impound_received_documents_sender_chk" CHECK ("sender" IS NULL OR char_length("sender") BETWEEN 1 AND 200),
    CONSTRAINT "impound_received_documents_response_chk" CHECK ("response_due_on" IS NULL OR "response_due_on" >= "received_on"),
    -- Anulado ⇔ tem motivo escrito (1..500); nunca motivo sem anulação, nunca anulação sem motivo.
    CONSTRAINT "impound_received_documents_void_chk" CHECK (("voided_at" IS NULL) = ("void_reason" IS NULL)),
    CONSTRAINT "impound_received_documents_void_reason_chk" CHECK ("void_reason" IS NULL OR char_length("void_reason") BETWEEN 1 AND 500)
);

CREATE UNIQUE INDEX "impound_received_documents_tenant_id_id_key"
  ON "impound_received_documents"("tenant_id", "id");
CREATE INDEX "impound_received_documents_tenant_id_process_id_received_on_idx"
  ON "impound_received_documents"("tenant_id", "process_id", "received_on");

ALTER TABLE "impound_received_documents"
  ADD CONSTRAINT "impound_received_documents_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_received_documents"
  ADD CONSTRAINT "impound_received_documents_tenant_id_process_id_fkey"
  FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "impound_received_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "impound_received_documents" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "impound_received_documents_tenant_isolation" ON "impound_received_documents";
CREATE POLICY "impound_received_documents_tenant_isolation" ON "impound_received_documents"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
