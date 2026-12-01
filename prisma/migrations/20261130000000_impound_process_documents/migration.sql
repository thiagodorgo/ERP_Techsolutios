-- B-LEG-M01-07 — Atos versionados do processo de custódia (termo de liberação e termo de compromisso do
-- arrematante; recibo de pagamento adiado para a quitação — M03-04). Tabela NOVA e aditiva: "impound_process_documents". Nenhuma tabela existente muda.
-- Nenhuma concessão de privilégio neste arquivo: o papel de execução recebe a tabela pelo privilégio padrão do
-- migrador (scripts/db-runtime-role.sh).
--
-- Um "documento" é o grupo (document_id); cada VERSÃO é uma linha IMUTÁVEL: nunca UPDATE/DELETE — correção é
-- nova versão com reason obrigatório (CHECK estrutural + trigger append-only). Reimprimir lê a versão CONGELADA
-- (payload + issued_at + issued_by), nunca o estado vivo do processo.
--
-- §2.8/allowlist: payload é JSONB-objeto SEM chave proibida (token/path/bucket/storage key/base64/tenant_id) —
-- mesmo jsonb_path do mobile_evidences.metadata_keys_chk. document_type validado na APP (enum aditivo).
-- RLS ENABLE + FORCE + política por organização. tenant_id 1º em todo índice.
-- Rollback: DROP TABLE IF EXISTS "impound_process_documents"; (política, trigger, índices, FKs e CHECKs caem junto).

BEGIN;

CREATE TABLE "impound_process_documents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "process_id" UUID NOT NULL,
    "document_type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "reason" TEXT,
    "payload" JSONB NOT NULL,
    "issued_by" UUID,
    "issued_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "impound_process_documents_pkey" PRIMARY KEY ("id"),
    -- Versão 1 nasce SEM motivo; toda correção é uma versão nova COM motivo escrito.
    CONSTRAINT "impound_process_documents_version_chk" CHECK ("version" >= 1),
    CONSTRAINT "impound_process_documents_reason_chk" CHECK (("version" = 1) = ("reason" IS NULL)),
    CONSTRAINT "impound_process_documents_reason_len_chk" CHECK ("reason" IS NULL OR char_length("reason") BETWEEN 1 AND 500),
    CONSTRAINT "impound_process_documents_title_chk" CHECK (char_length("title") BETWEEN 1 AND 200),
    -- Nenhuma chave proibida no payload congelado, em nenhum nível, sem diferenciar maiúsculas de minúsculas.
    CONSTRAINT "impound_process_documents_payload_chk"
      CHECK (jsonb_typeof("payload") = 'object' AND NOT jsonb_path_exists("payload",
        '$.** ? (@.type() == "object").keyvalue() ? (@.key like_regex "^(token|access[_-]?token|refresh[_-]?token|authorization|bearer|password|secret|bucket|storage[_-]?key|file[_-]?url|absolute[_-]?path|local[_-]?path|path|base64|file[_-]?data|tenant[_-]?id)$" flag "i")'))
);

CREATE UNIQUE INDEX "impound_process_documents_tenant_id_id_key"
  ON "impound_process_documents"("tenant_id", "id");
-- Um documento (tenant, document_id) tem exatamente UMA versão N.
CREATE UNIQUE INDEX "impound_process_documents_tenant_id_document_id_version_key"
  ON "impound_process_documents"("tenant_id", "document_id", "version");
CREATE INDEX "impound_process_documents_tenant_id_process_id_document_id_idx"
  ON "impound_process_documents"("tenant_id", "process_id", "document_id");
CREATE INDEX "impound_process_documents_tenant_id_document_type_idx"
  ON "impound_process_documents"("tenant_id", "document_type");

ALTER TABLE "impound_process_documents"
  ADD CONSTRAINT "impound_process_documents_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_process_documents"
  ADD CONSTRAINT "impound_process_documents_tenant_id_process_id_fkey"
  FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_process_documents"
  ADD CONSTRAINT "impound_process_documents_tenant_id_issued_by_fkey"
  FOREIGN KEY ("tenant_id", "issued_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION public."impound_process_documents_block_mutation"() RETURNS trigger LANGUAGE plpgsql AS $impound_doc_immut$ BEGIN RAISE EXCEPTION 'impound_process_documents is append-only: % is forbidden. A document version is a formal act and cannot be edited or removed.', TG_OP USING ERRCODE = 'restrict_violation'; END; $impound_doc_immut$;

CREATE TRIGGER "impound_process_documents_block_mutation"
  BEFORE UPDATE OR DELETE ON "impound_process_documents"
  FOR EACH ROW EXECUTE FUNCTION public."impound_process_documents_block_mutation"();

ALTER TABLE "impound_process_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "impound_process_documents" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "impound_process_documents_tenant_isolation" ON "impound_process_documents";
CREATE POLICY "impound_process_documents_tenant_isolation" ON "impound_process_documents"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
