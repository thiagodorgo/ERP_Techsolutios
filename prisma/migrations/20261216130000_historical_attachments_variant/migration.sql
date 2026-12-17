-- B-LEG-M14-01C (F3, Emenda B `D-DONO-1612-M14-01C-VARIANTE` opção B) — coluna anulável `variant` na identidade
-- da peça em `historical_attachments` (foto original × derivada do mesmo papel de origem). Estritamente up-only /
-- não-destrutiva: ADD COLUMN nullable (SEM backfill, SEM invenção de valor — a linha legada permanece com `variant`
-- NULL e conserva a chave de 6 colunas) e troca do índice único de 6 para 7 colunas (mesmo nome) + índice parcial
-- `WHERE "variant" IS NULL` (mecanismo de unicidade das linhas legadas com NULL). Nenhum DELETE/DROP de linha;
-- o único DROP é o do índice anterior, recriado na sentença seguinte. SEM CHECK de banco para `variant` (limite de
-- `D-DONO-1612-M14-01C-VARIANTE`): os valores são fechados em código TypeScript (`LEGACY_MEDIA_VARIANTS`) e presos
-- por teste de rejeição e mutação literal. A coluna herda a RLS da tabela (mesma linha; `historical_attachments` já
-- tem ENABLE/FORCE + policy `historical_attachments_tenant_isolation` desde a migração anterior) — nenhuma policy nova.
--
-- Rollback (ordem reversa; up-only por política — DROP só em rollback manual):
--   DROP INDEX IF EXISTS "historical_attachments_origin_piece_null_key";
--   DROP INDEX IF EXISTS "historical_attachments_origin_piece_key";
--   CREATE UNIQUE INDEX "historical_attachments_origin_piece_key"
--     ON "historical_attachments" ("tenant_id", "source_system", "source_table", "source_key", "source_column", "piece_role");
--   ALTER TABLE "historical_attachments" DROP COLUMN IF EXISTS "variant";
BEGIN;

-- Sob FORCE RLS um papel sem bypass recebe erro (nunca "UPDATE 0" em silêncio). Precedente:
-- 20261213140000_historical_attachment_origin.
SET LOCAL row_security = off;

ALTER TABLE "historical_attachments" ADD COLUMN "variant" TEXT;

DROP INDEX "historical_attachments_origin_piece_key";

CREATE UNIQUE INDEX "historical_attachments_origin_piece_key" ON "historical_attachments" ("tenant_id", "source_system", "source_table", "source_key", "source_column", "piece_role", "variant");

CREATE UNIQUE INDEX "historical_attachments_origin_piece_null_key"
  ON "historical_attachments" ("tenant_id", "source_system", "source_table", "source_key", "source_column", "piece_role")
  WHERE "variant" IS NULL;

-- RLS ENABLE/FORCE e policy de tenant seguem inalterados

COMMIT;