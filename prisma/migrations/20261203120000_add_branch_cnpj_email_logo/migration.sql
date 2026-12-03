-- B-LEG-M12-11b — filial (a "empresa" do legado, D-M02-7): CNPJ, e-mail da empresa e vínculo do logo.
-- O binário do logo vive no storage único de anexos (entity_type 'branch', tabela `attachments`, já
-- medida no rateio); a coluna guarda SOMENTE o id do anexo — nunca storage key, binário ou segredo
-- (AGENTS.md Parte B §2 item 8). Aditiva pura: três colunas nuláveis, nenhum dado existente é tocado.
-- ROLLBACK (manual):
--   ALTER TABLE "branches"
--     DROP COLUMN "logo_attachment_id",
--     DROP COLUMN "company_email",
--     DROP COLUMN "cnpj";
BEGIN;

ALTER TABLE "branches"
  ADD COLUMN "cnpj" TEXT,
  ADD COLUMN "company_email" TEXT,
  ADD COLUMN "logo_attachment_id" UUID;

COMMIT;
