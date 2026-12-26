-- B-LEG-M05-08b — procedência da importação das apresentações antigas (A14.3 adaptada à base entregue: a 08a
-- fundida é RBAC-only e não existe o modelo de versão-snapshot LEGACY_IMPORT do plano; segue o molde vizinho do
-- leilão: coluna origin MANUAL|LEGACY_IMPORT + referência de origem). Fechamento importado com autor ausente,
-- motivo ausente ou ambos é projetável (decisões E14/E15, decisoes-dono.md:1115-1121): os CHECKs de apresentação
-- e anulação admitem a ausência SOMENTE para a linha LEGACY_IMPORT assim identificada. Backfill não rotula linha
-- operacional: origin nasce 'MANUAL' por padrão e o gatilho impede qualquer alteração posterior da procedência.
-- Rollback manual: DROP TRIGGER "impound_presentations_lock_import_origin" ON "impound_presentations";
--   DROP FUNCTION "impound_presentations_lock_import_origin"();
--   recriar presented_chk/void_chk originais de 20261202010000 e DROP COLUMN legacy_payload_hash,
--   legacy_source_key, origin (somente após remover todas as linhas LEGACY_IMPORT).
BEGIN;

ALTER TABLE "impound_presentations"
  ADD COLUMN "origin" VARCHAR(20) NOT NULL DEFAULT 'MANUAL',
  ADD COLUMN "legacy_source_key" VARCHAR(190),
  ADD COLUMN "legacy_payload_hash" CHAR(64);

ALTER TABLE "impound_presentations"
  ADD CONSTRAINT "impound_presentations_origin_chk" CHECK ("origin" IN ('MANUAL', 'LEGACY_IMPORT')),
  ADD CONSTRAINT "impound_presentations_legacy_source_key_chk"
    CHECK (("legacy_source_key" IS NULL) = ("origin" <> 'LEGACY_IMPORT')),
  ADD CONSTRAINT "impound_presentations_legacy_payload_hash_chk"
    CHECK ("legacy_payload_hash" IS NULL OR "origin" = 'LEGACY_IMPORT');

-- Baixa apresentada: ERP mantém o pareamento autor/data; a importação identificada admite autor ausente.
-- Autor sem data continua proibido para todos.
ALTER TABLE "impound_presentations" DROP CONSTRAINT "impound_presentations_presented_chk";
ALTER TABLE "impound_presentations"
  ADD CONSTRAINT "impound_presentations_presented_chk" CHECK (
    ("presented_at" IS NULL OR "presented_by" IS NOT NULL OR "origin" = 'LEGACY_IMPORT')
    AND ("presented_by" IS NULL OR "presented_at" IS NOT NULL)
  );

-- Anulação: ERP mantém motivo obrigatório; a exclusão antiga identificada admite motivo ausente.
-- Motivo sem anulação continua proibido para todos; o tamanho válido do motivo presente segue no void_reason_chk.
ALTER TABLE "impound_presentations" DROP CONSTRAINT "impound_presentations_void_chk";
ALTER TABLE "impound_presentations"
  ADD CONSTRAINT "impound_presentations_void_chk" CHECK (
    ("voided_at" IS NULL OR "void_reason" IS NOT NULL OR "origin" = 'LEGACY_IMPORT')
    AND ("void_reason" IS NULL OR "voided_at" IS NOT NULL)
  );

-- Idempotência da projeção no banco: uma obrigação por origem legada (replay concorrente grava uma projeção).
CREATE UNIQUE INDEX "impound_presentations_tenant_id_legacy_source_key_key"
  ON "impound_presentations"("tenant_id", "legacy_source_key");

-- A procedência atribuída é imutável (vedada toda alteração posterior dos vínculos de importação).
CREATE FUNCTION "impound_presentations_lock_import_origin"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'impound_presentations import origin is immutable: % is forbidden.', TG_OP
    USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "impound_presentations_lock_import_origin"
  BEFORE UPDATE ON "impound_presentations"
  FOR EACH ROW
  WHEN ((NEW."origin" IS DISTINCT FROM OLD."origin")
     OR (NEW."legacy_source_key" IS DISTINCT FROM OLD."legacy_source_key")
     OR (NEW."legacy_payload_hash" IS DISTINCT FROM OLD."legacy_payload_hash"))
  EXECUTE FUNCTION "impound_presentations_lock_import_origin"();

COMMIT;
