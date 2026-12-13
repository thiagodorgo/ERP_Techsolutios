-- B-LEG-M08-06b — os três documentos de saída passam a sair SEM pessoa (decisão do dono de 12/12: termos iguais
-- ao velho, nenhum dado pessoal lido, registrado ou enviado quando o papel não o imprime). A coluna party_id
-- deixa de ser obrigatória e um CHECK, sem condição por tipo de documento, garante que o registro sem pessoa
-- também não carrega papel nem dado pessoal. Aditiva: FK, índices, RLS/FORCE e o gatilho append-only da
-- migração 20261211120000_add_process_document_prints continuam intactos e nenhuma linha antiga é alterada.
-- Nenhuma sentença é CONCURRENTLY, então o arquivo é atômico inteiro.
BEGIN;

ALTER TABLE "process_document_prints" ALTER COLUMN "party_id" DROP NOT NULL;
ALTER TABLE "process_document_prints" ADD CONSTRAINT "process_document_prints_party_required_chk"
  CHECK (party_id IS NOT NULL OR (party_role IS NULL AND party_role_id IS NULL AND with_personal_data = false));

COMMIT;
