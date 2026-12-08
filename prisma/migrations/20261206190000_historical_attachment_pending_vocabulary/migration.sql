-- B-LEG-M02-15a (Emenda 4): historical_attachments passa a aceitar o anexo que ainda espera a ingestão.
-- Aditiva: só acrescenta um valor a cada lista ("legacy_base64" em kind, "pending_ingestion" em status).
-- Nenhuma linha é alterada nem apagada, e todo valor aceito antes continua aceito.
-- Atômica: as 4 sentenças valem juntas ou nenhuma vale.
-- A volta é manual, nunca automática, e está no rodapé "-- down".

BEGIN;

ALTER TABLE "historical_attachments" DROP CONSTRAINT "historical_attachments_kind_chk";

ALTER TABLE "historical_attachments" ADD CONSTRAINT "historical_attachments_kind_chk"
  CHECK ("kind" IN ('photo', 'signature', 'pdf', 'dfe_link', 'message_body', 'webhook_body', 'legacy_base64'));

ALTER TABLE "historical_attachments" DROP CONSTRAINT "historical_attachments_status_chk";

ALTER TABLE "historical_attachments" ADD CONSTRAINT "historical_attachments_status_chk"
  CHECK ("status" IN ('stored', 'missing', 'quarantine', 'scan_failed', 'pending_ingestion'));

COMMIT;

-- down
-- Só se aplica com ZERO linha usando os valores novos. Com linha pendente a volta falha (23514) e nada muda:
-- nunca apague nem reescreva linha para a volta passar; conserte para a frente.
-- BEGIN;
--   ALTER TABLE "historical_attachments" DROP CONSTRAINT "historical_attachments_kind_chk";
--   ALTER TABLE "historical_attachments" ADD CONSTRAINT "historical_attachments_kind_chk" CHECK ("kind" IN ('photo', 'signature', 'pdf', 'dfe_link', 'message_body', 'webhook_body'));
--   ALTER TABLE "historical_attachments" DROP CONSTRAINT "historical_attachments_status_chk";
--   ALTER TABLE "historical_attachments" ADD CONSTRAINT "historical_attachments_status_chk" CHECK ("status" IN ('stored', 'missing', 'quarantine', 'scan_failed'));
-- COMMIT;
