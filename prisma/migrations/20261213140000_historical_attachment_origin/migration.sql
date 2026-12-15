-- B-LEG-M02-15b-fix (PR-1, R5) — identidade e colocação da peça M02 em historical_attachments.
-- Uma peça = UMA linha: chave natural (organização, sistema, tabela, chave da linha legada, coluna, papel).
-- Aditiva: sete colunas novas, backfill só das colunas novas, restrições e índice único. Nenhum DROP, nenhum DELETE.
-- Falha fechada: duplicata de origem ou linha sem registro de origem aborta a migração e recua sem resíduo
-- (decisão D-MIG-FOTO-INVALIDA-NAO-APAGA: nunca descartar duplicata em silêncio).
-- Nomes e ações = o que prisma/schema.prisma declara (K12: tests/cheque-title-link-migration-drill-db.test.ts).
BEGIN;

-- Sob FORCE RLS um papel sem bypass recebe erro (nunca "UPDATE 0" em silêncio). Precedente:
-- 20261130020000_yard_vehicle_class_category_map.
SET LOCAL row_security = off;

ALTER TABLE "historical_attachments"
  ADD COLUMN "source_system" TEXT,
  ADD COLUMN "source_key" TEXT,
  ADD COLUMN "piece_role" TEXT,
  ADD COLUMN "process_id" UUID,
  ADD COLUMN "stage" TEXT,
  ADD COLUMN "position" TEXT,
  ADD COLUMN "content_type" TEXT;

UPDATE "historical_attachments" a
   SET "source_system" = r."source_system",
       "source_key" = r."source_key"
  FROM "historical_records" r
 WHERE r."tenant_id" = a."tenant_id"
   AND r."id" = a."historical_record_id";

UPDATE "historical_attachments" a
   SET "piece_role" = CASE
     WHEN (a."source_column" LIKE '%assinatura%' OR a."source_column" = 'vi_ass_cliente')
          AND a."kind" IN ('legacy_base64', 'signature', 'photo') THEN 'signature'
     WHEN (a."source_column" LIKE '%assinatura%' OR a."source_column" = 'vi_ass_cliente') THEN NULL
     WHEN a."source_column" = 'ms_mensagem' THEN 'message_body'
     WHEN a."kind" <> 'legacy_base64' THEN a."kind"
     ELSE NULL
   END;

ALTER TABLE "historical_attachments" ALTER COLUMN "source_system" SET NOT NULL;
ALTER TABLE "historical_attachments" ALTER COLUMN "source_key" SET NOT NULL;
ALTER TABLE "historical_attachments" ALTER COLUMN "piece_role" SET NOT NULL;

ALTER TABLE "historical_attachments"
  ADD CONSTRAINT "historical_attachments_piece_role_chk"
    CHECK ("piece_role" IN ('photo', 'signature', 'pdf', 'dfe_link', 'message_body', 'webhook_body')),
  ADD CONSTRAINT "historical_attachments_stage_chk"
    CHECK ("stage" IS NULL OR "stage" IN ('ENTRY', 'EXIT', 'DOCUMENTS', 'REPAIRS')),
  ADD CONSTRAINT "historical_attachments_placement_chk"
    CHECK (("stage" IS NULL) = ("position" IS NULL));

CREATE INDEX "historical_attachments_tenant_id_process_id_idx"
  ON "historical_attachments"("tenant_id", "process_id");

ALTER TABLE "historical_attachments"
  ADD CONSTRAINT "historical_attachments_tenant_id_process_id_fkey"
  FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "historical_attachments_origin_piece_key"
  ON "historical_attachments" ("tenant_id", "source_system", "source_table", "source_key", "source_column", "piece_role");

COMMIT;
