-- B-LIBERACAO-VERSAO (F1) — versionamento de conteúdo da liberação: ninguém desfaz em silêncio o que o outro gravou.
-- content_version sobe 1 a cada gravação ACEITA de campo digitado (mesmo repetida); field_versions carimba, por campo
-- enviado, a versão em que foi gravado e por quem — NUNCA o valor. Aditiva: liberação em andamento começa na versão 1.
-- Rollback: (parar o servidor novo antes de mexer no banco; apagar as colunas PERDE o registro de quem gravou o quê)
--   ALTER TABLE "impound_releases" DROP CONSTRAINT "impound_releases_field_versions_ck";
--   ALTER TABLE "impound_releases" DROP CONSTRAINT "impound_releases_content_version_ck";
--   ALTER TABLE "impound_releases" DROP COLUMN "field_versions";
--   ALTER TABLE "impound_releases" DROP COLUMN "content_version";

BEGIN;
ALTER TABLE "impound_releases"
  ADD COLUMN "content_version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "field_versions" JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE "impound_releases"
  ADD CONSTRAINT "impound_releases_content_version_ck" CHECK ("content_version" >= 1);
ALTER TABLE "impound_releases"
  ADD CONSTRAINT "impound_releases_field_versions_ck" CHECK (jsonb_typeof("field_versions") = 'object');
COMMIT;