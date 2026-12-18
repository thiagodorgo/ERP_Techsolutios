-- B-GRV-MIGRACAO-MIDIA (B-GRV-M14-01C) — andamento durável do envio da virada (banco e mídia) por link temporário
-- multipart direto no armazenamento privado. Decisões do dono: decisoes-dono.md:1728 (link temporário multipart),
-- :1742 (tabela tenant-scoped + rota só do administrador da organização), :726 (§25 = B, guardar indefinidamente),
-- D-DONO-1812-RESPOSTAS-MANHA itens 15 (link de parte = 1 hora) e 16 (envio parado abandonado em 7 dias).
-- Migração ADITIVA: cria uma tabela, seus índices, CHECKs, FKs tenant-first, RLS ENABLE + FORCE com policy de
-- organização, e a identidade `legacy_import:media_upload` concedida SOMENTE a `tenant_admin`.
-- Nenhum dado real é carregado. Nenhuma tabela existente é alterada.
--
-- Rollback manual (destrutivo, nunca automático; só sem envio real registrado):
--   BEGIN;
--   DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE key = 'legacy_import:media_upload');
--   DELETE FROM permissions WHERE key = 'legacy_import:media_upload';
--   DROP TABLE "legacy_media_uploads";
--   COMMIT;

BEGIN;

CREATE TABLE "legacy_media_uploads" (
    "upload_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "client_action_id" UUID NOT NULL,
    "import_batch_id" UUID NOT NULL,
    "storage_upload_id" TEXT,
    "storage_key" TEXT NOT NULL,
    "expected_size_bytes" BIGINT NOT NULL,
    "expected_sha256" CHAR(64) NOT NULL,
    "content_type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'initiating',
    "completed_parts" JSONB NOT NULL DEFAULT '[]',
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "completed_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "legacy_media_uploads_pkey" PRIMARY KEY ("upload_id"),
    CONSTRAINT "legacy_media_uploads_status_chk" CHECK ("status" IN ('initiating', 'uploading', 'verifying', 'ready', 'failed', 'aborted', 'expired')),
    CONSTRAINT "legacy_media_uploads_sha256_chk" CHECK ("expected_sha256" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "legacy_media_uploads_size_chk" CHECK ("expected_size_bytes" BETWEEN 1 AND 5368709120),
    CONSTRAINT "legacy_media_uploads_content_type_chk" CHECK (char_length(btrim("content_type")) BETWEEN 1 AND 255),
    CONSTRAINT "legacy_media_uploads_storage_key_chk" CHECK (char_length("storage_key") BETWEEN 1 AND 1024),
    CONSTRAINT "legacy_media_uploads_completed_parts_chk" CHECK (jsonb_typeof("completed_parts") = 'array'),
    CONSTRAINT "legacy_media_uploads_storage_upload_chk" CHECK ("status" NOT IN ('uploading', 'verifying', 'ready') OR "storage_upload_id" IS NOT NULL),
    CONSTRAINT "legacy_media_uploads_ready_chk" CHECK ("status" <> 'ready' OR "completed_at" IS NOT NULL)
);

CREATE UNIQUE INDEX "legacy_media_uploads_tenant_id_upload_id_key"
  ON "legacy_media_uploads"("tenant_id", "upload_id");
CREATE UNIQUE INDEX "legacy_media_uploads_upload_action_key"
  ON "legacy_media_uploads"("tenant_id", "upload_id", "client_action_id");
CREATE INDEX "legacy_media_uploads_tenant_batch_idx"
  ON "legacy_media_uploads"("tenant_id", "import_batch_id");
CREATE INDEX "legacy_media_uploads_tenant_status_expires_idx"
  ON "legacy_media_uploads"("tenant_id", "status", "expires_at");

ALTER TABLE "legacy_media_uploads"
  ADD CONSTRAINT "legacy_media_uploads_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "legacy_media_uploads"
  ADD CONSTRAINT "legacy_media_uploads_tenant_id_import_batch_id_fkey"
  FOREIGN KEY ("tenant_id", "import_batch_id") REFERENCES "legacy_import_batches"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "legacy_media_uploads" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "legacy_media_uploads" FORCE ROW LEVEL SECURITY;
CREATE POLICY "legacy_media_uploads_tenant_isolation" ON "legacy_media_uploads"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

INSERT INTO permissions (key, description)
VALUES ('legacy_import:media_upload', 'Enviar o banco e a mídia da virada por link temporário privado, na própria organização.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'legacy_import:media_upload'
   AND r.key = 'tenant_admin'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
