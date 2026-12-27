-- Preserva os tipos existentes e acrescenta a impressão do termo de vistoria de saída.
BEGIN;
ALTER TABLE "process_document_prints" DROP CONSTRAINT "process_document_prints_type_chk";
ALTER TABLE "process_document_prints" ADD CONSTRAINT "process_document_prints_type_chk"
  CHECK ("document_type" IN ('TRANSPORT_AUTHORIZATION','DRIVER_TERM','REPAIR_SHOP_TERM','RELEASE_RECEIPT','AUCTION_COMMITMENT_TERM','REPAIR_PRESENTATION_TERM','JUDICIAL_RELEASE_TERM','ENTRY_INSPECTION_TERM','EXIT_INSPECTION_TERM'));
COMMIT;
