-- B-LEG-M12-11 — dados cadastrais da organização, sem credenciais fiscais ou referências de storage públicas.
-- Rollback manual: remover somente as colunas abaixo após confirmar que nenhum consumidor depende delas.
BEGIN;

ALTER TABLE "tenant_billing_profiles"
  ADD COLUMN "trade_name" TEXT,
  ADD COLUMN "state_registration" TEXT,
  ADD COLUMN "phone" TEXT,
  ADD COLUMN "complement" TEXT,
  ADD COLUMN "contact_name" TEXT,
  ADD COLUMN "contact_email" TEXT,
  ADD COLUMN "contact_phone" TEXT,
  ADD COLUMN "accountant_name" TEXT,
  ADD COLUMN "accountant_email" TEXT,
  ADD COLUMN "accountant_phone" TEXT;

COMMIT;
