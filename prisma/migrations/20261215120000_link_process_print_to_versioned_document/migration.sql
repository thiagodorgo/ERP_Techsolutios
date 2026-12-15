-- B-LEG-M02-12 (fatia 12a) — liga ProcessDocumentPrint à versão imutável ImpoundProcessDocument que prova o
-- CONTEÚDO impresso (snapshot versionado). Coluna NULL apenas para impressões históricas anteriores ao bloco;
-- toda nova emissão (issue-and-print) preenche pela aplicação. FK composta tenant-first ON DELETE RESTRICT
-- (ato nunca cascateia; retenção ≥5 anos) e índice nomeado, exatamente como o plano §4.2 exige. ADITIVA:
-- nenhuma sentença é CONCURRENTLY, então o arquivo leva BEGIN/COMMIT (B-GUARD-MIGRACAO G2) e é atômico inteiro.
BEGIN;

ALTER TABLE "process_document_prints" ADD COLUMN "versioned_document_id" UUID;

CREATE INDEX "process_document_prints_tenant_versioned_document_idx"
  ON "process_document_prints"("tenant_id", "versioned_document_id");

ALTER TABLE "process_document_prints"
  ADD CONSTRAINT "process_document_prints_tenant_versioned_document_fkey"
  FOREIGN KEY ("tenant_id", "versioned_document_id")
  REFERENCES "impound_process_documents"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;