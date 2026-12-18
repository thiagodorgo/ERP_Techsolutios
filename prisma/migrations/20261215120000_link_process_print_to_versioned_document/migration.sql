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
  ADD CONSTRAINT "process_document_prints_tenant_id_versioned_document_id_fkey"
  FOREIGN KEY ("tenant_id", "versioned_document_id")
  REFERENCES "impound_process_documents"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- Errata C9-CHECK (15/12): AMPLIAR o guarda process_document_prints_type_chk preservando a
-- restrição fail-closed. A restrição é recriada com validação imediata das linhas existentes (sem
-- postergação) e falha se houver valor inválido. Conjunto exato de sete tipos (3 antigos + 4 da 12a).
-- A 12b fará o próximo WIDEN em migração própria; a 12a não antecipa tipos da 12b/12c.
ALTER TABLE "process_document_prints" DROP CONSTRAINT "process_document_prints_type_chk";
ALTER TABLE "process_document_prints"
  ADD CONSTRAINT "process_document_prints_type_chk"
  CHECK ("document_type" IN ('TRANSPORT_AUTHORIZATION','DRIVER_TERM','REPAIR_SHOP_TERM','RELEASE_RECEIPT','AUCTION_COMMITMENT_TERM','REPAIR_PRESENTATION_TERM','JUDICIAL_RELEASE_TERM'));

COMMIT;