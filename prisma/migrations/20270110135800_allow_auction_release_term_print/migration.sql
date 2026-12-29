-- B-LEG-M06-06 (06b · retrato) — permite a impressão do termo de liberação de veículo leiloado
-- (AUCTION_RELEASE_TERM), o segundo termo do leilão, preso ao ato de retirada (fatia 05).
-- Só de acréscimo: preserva os dez tipos existentes do CHECK e acrescenta o novo.
-- Sentença ÚNICA (ALTER com duas ações: o Postgres processa o DROP antes do ADD), envolta em
-- BEGIN/COMMIT — forma tolerada pelo migration-transaction-guard (isenta de G2/G6).
-- Rollback: repor o CHECK sem 'AUCTION_RELEASE_TERM' (molde: 20270106142300_allow_exit_inspection_term_print).
BEGIN;
ALTER TABLE "process_document_prints"
  DROP CONSTRAINT "process_document_prints_type_chk",
  ADD CONSTRAINT "process_document_prints_type_chk"
  CHECK ("document_type" IN ('TRANSPORT_AUTHORIZATION','DRIVER_TERM','REPAIR_SHOP_TERM','RELEASE_RECEIPT','AUCTION_COMMITMENT_TERM','REPAIR_PRESENTATION_TERM','JUDICIAL_RELEASE_TERM','ENTRY_INSPECTION_TERM','EXIT_INSPECTION_TERM','AUCTION_RELEASE_TERM'));
COMMIT;
