-- Versão esperada do chamado no momento do aceite: distingue o reenvio legítimo
-- (mesma chave + mesma versão) do aceite com dado divergente (mesma chave + versão diferente → 409).
-- Reversão: ALTER TABLE authority_removal_requests DROP COLUMN receive_expected_updated_at;
BEGIN;

ALTER TABLE authority_removal_requests ADD COLUMN receive_expected_updated_at TIMESTAMPTZ(6);

COMMIT;