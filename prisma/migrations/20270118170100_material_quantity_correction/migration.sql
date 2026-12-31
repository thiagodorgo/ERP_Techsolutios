BEGIN;

-- Proveniência das diferenças por lançamento e recibo do client_action_id.
-- O movimento continua imutável; o saldo é a soma do razão existente.
ALTER TABLE "stock_movements" ADD COLUMN "correction_metadata" JSONB;

COMMIT;
