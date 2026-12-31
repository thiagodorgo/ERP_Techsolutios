-- B-GRV-PAGAMENTOS-PLATAFORMA (CA-04, CA-05 e CA-09): só acréscimo.
--   1. impound_payment_intents.request_digest: impressão do pedido, para recusar a mesma chave com outro corpo.
--      Linha antiga fica nula e o replay dela é recusado (falha fechada).
--   2. patio_charge_outbox.first_attempt_at: início da janela de idempotência do provedor.
--      Linha antiga já tentada usa created_at na leitura; não há carga de dados.
--   3. O cofre passa a aceitar credencial do Stripe, como a tabela de configuração já aceita.
--
-- Volta (manual):
--   BEGIN;
--   ALTER TABLE "billing_provider_credentials" DROP CONSTRAINT "billing_provider_credentials_provider_check";
--   ALTER TABLE "billing_provider_credentials" ADD CONSTRAINT "billing_provider_credentials_provider_check" CHECK ("provider" IN ('asaas', 'iugu', 'mercadopago', 'focusnfe', 'nfeio', 'plugnotas'));
--   ALTER TABLE "patio_charge_outbox" DROP COLUMN "first_attempt_at";
--   ALTER TABLE "impound_payment_intents" DROP COLUMN "request_digest";
--   COMMIT;
BEGIN;

ALTER TABLE "impound_payment_intents" ADD COLUMN "request_digest" TEXT;
ALTER TABLE "impound_payment_intents" ADD CONSTRAINT "impound_payment_intents_request_digest_chk"
  CHECK ("request_digest" IS NULL OR "request_digest" ~ '^[0-9a-f]{64}$');

ALTER TABLE "patio_charge_outbox" ADD COLUMN "first_attempt_at" TIMESTAMPTZ(6);

ALTER TABLE "billing_provider_credentials" DROP CONSTRAINT "billing_provider_credentials_provider_check";
ALTER TABLE "billing_provider_credentials" ADD CONSTRAINT "billing_provider_credentials_provider_check"
  CHECK ("provider" IN ('asaas', 'iugu', 'mercadopago', 'stripe', 'focusnfe', 'nfeio', 'plugnotas'));

COMMIT;
