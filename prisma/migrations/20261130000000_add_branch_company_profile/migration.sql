-- B-LEG-M12-11 — dados cadastrais da empresa legada (= filial, D-M02-7), sem credenciais fiscais.
-- Os campos vivem em `branches` (filial), não em `tenant_billing_profiles` (perfil de cobrança da organização).
-- Rollback manual: remover somente as colunas abaixo após confirmar que nenhum consumidor depende delas.
BEGIN;

ALTER TABLE "branches"
  ADD COLUMN "trade_name" TEXT,
  ADD COLUMN "state_registration" TEXT,
  ADD COLUMN "phone" TEXT,
  ADD COLUMN "postal_code" TEXT,
  ADD COLUMN "street" TEXT,
  ADD COLUMN "number" TEXT,
  ADD COLUMN "complement" TEXT,
  ADD COLUMN "district" TEXT,
  ADD COLUMN "city" TEXT,
  ADD COLUMN "city_ibge" TEXT,
  ADD COLUMN "state" TEXT,
  ADD COLUMN "contact_name" TEXT,
  ADD COLUMN "contact_email" TEXT,
  ADD COLUMN "contact_phone" TEXT,
  ADD COLUMN "accountant_name" TEXT,
  ADD COLUMN "accountant_email" TEXT,
  ADD COLUMN "accountant_phone" TEXT;

COMMIT;
