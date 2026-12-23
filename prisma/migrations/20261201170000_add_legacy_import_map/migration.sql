-- B-LEG-M14-04 — mapa velho → novo e lote retomável. Migração aditiva e tenant-first;
-- RLS é ENABLE + FORCE nas duas tabelas. Nenhum dado real é carregado neste bloco.
-- Rollback manual (destrutivo, nunca automático): remover primeiro as quatro FKs de lote do
-- arquivo histórico e depois DROP TABLE legacy_record_maps, legacy_import_batches, somente sem carga.

BEGIN;

CREATE TABLE "legacy_import_batches" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "source_snapshot" TEXT NOT NULL,
    "extractor_version" TEXT NOT NULL,
    "transformer_version" TEXT NOT NULL,
    "dictionary_version" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'planned',
    "checkpoint" JSONB,
    "rows_read" BIGINT NOT NULL DEFAULT 0,
    "rows_written" BIGINT NOT NULL DEFAULT 0,
    "rows_held" BIGINT NOT NULL DEFAULT 0,
    "rows_skipped_structure_only" BIGINT NOT NULL DEFAULT 0,
    "started_at" TIMESTAMPTZ(6),
    "finished_at" TIMESTAMPTZ(6),
    "operator_id" UUID,
    "created_by" UUID,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "legacy_import_batches_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "legacy_import_batches_snapshot_chk" CHECK (char_length(btrim("source_snapshot")) BETWEEN 1 AND 512),
    CONSTRAINT "legacy_import_batches_extractor_version_chk" CHECK (char_length(btrim("extractor_version")) BETWEEN 1 AND 100),
    CONSTRAINT "legacy_import_batches_transformer_version_chk" CHECK (char_length(btrim("transformer_version")) BETWEEN 1 AND 100),
    CONSTRAINT "legacy_import_batches_dictionary_version_chk" CHECK (char_length(btrim("dictionary_version")) BETWEEN 1 AND 100),
    CONSTRAINT "legacy_import_batches_scope_chk" CHECK ("scope" IN ('organization', 'people', 'yard', 'billing', 'finance', 'fiscal', 'inspection', 'media', 'archive')),
    CONSTRAINT "legacy_import_batches_state_chk" CHECK ("state" IN ('planned', 'running', 'paused', 'done', 'failed', 'rolled_back')),
    CONSTRAINT "legacy_import_batches_checkpoint_object_chk" CHECK ("checkpoint" IS NULL OR jsonb_typeof("checkpoint") = 'object'),
    CONSTRAINT "legacy_import_batches_counters_chk" CHECK (
      "rows_read" >= 0 AND "rows_written" >= 0 AND "rows_held" >= 0 AND "rows_skipped_structure_only" >= 0
    ),
    CONSTRAINT "legacy_import_batches_finished_chk" CHECK ("finished_at" IS NULL OR ("started_at" IS NOT NULL AND "finished_at" >= "started_at"))
);

CREATE TABLE "legacy_record_maps" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "source_system" TEXT NOT NULL,
    "source_table" TEXT NOT NULL,
    "source_key" TEXT NOT NULL,
    "source_key_normalized" TEXT NOT NULL,
    "target_model" TEXT NOT NULL,
    "target_id" UUID NOT NULL,
    "relation_type" TEXT NOT NULL,
    "import_batch_id" UUID NOT NULL,
    "created_by" UUID,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "legacy_record_maps_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "legacy_record_maps_source_system_chk" CHECK (char_length(btrim("source_system")) BETWEEN 1 AND 100),
    CONSTRAINT "legacy_record_maps_source_table_chk" CHECK (char_length(btrim("source_table")) BETWEEN 1 AND 100),
    CONSTRAINT "legacy_record_maps_source_key_chk" CHECK (char_length("source_key") BETWEEN 1 AND 512),
    CONSTRAINT "legacy_record_maps_source_key_normalized_chk" CHECK (char_length("source_key_normalized") BETWEEN 1 AND 512),
    CONSTRAINT "legacy_record_maps_target_model_chk" CHECK (char_length(btrim("target_model")) BETWEEN 1 AND 100),
    CONSTRAINT "legacy_record_maps_relation_type_chk" CHECK ("relation_type" IN ('1:1', '1:N'))
);

CREATE UNIQUE INDEX "legacy_import_batches_tenant_id_id_key"
  ON "legacy_import_batches"("tenant_id", "id");
CREATE INDEX "legacy_import_batches_tenant_id_state_created_at_idx"
  ON "legacy_import_batches"("tenant_id", "state", "created_at");
CREATE INDEX "legacy_import_batches_tenant_id_snapshot_versions_idx"
  ON "legacy_import_batches"("tenant_id", "source_snapshot", "extractor_version", "transformer_version", "dictionary_version");

CREATE UNIQUE INDEX "legacy_record_maps_tenant_id_id_key"
  ON "legacy_record_maps"("tenant_id", "id");
CREATE UNIQUE INDEX "legacy_record_maps_origin_target_key"
  ON "legacy_record_maps"("tenant_id", "source_system", "source_table", "source_key", "target_model", "target_id");
CREATE INDEX "legacy_record_maps_tenant_id_import_batch_id_idx"
  ON "legacy_record_maps"("tenant_id", "import_batch_id");
CREATE INDEX "legacy_record_maps_normalized_source_idx"
  ON "legacy_record_maps"("tenant_id", "source_system", "source_table", "source_key_normalized");
CREATE INDEX "legacy_record_maps_tenant_id_target_model_target_id_idx"
  ON "legacy_record_maps"("tenant_id", "target_model", "target_id");

ALTER TABLE "legacy_import_batches"
  ADD CONSTRAINT "legacy_import_batches_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "legacy_record_maps"
  ADD CONSTRAINT "legacy_record_maps_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "legacy_record_maps"
  ADD CONSTRAINT "legacy_record_maps_tenant_id_import_batch_id_fkey"
  FOREIGN KEY ("tenant_id", "import_batch_id") REFERENCES "legacy_import_batches"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "historical_records"
  ADD CONSTRAINT "historical_records_tenant_id_import_batch_id_fkey"
  FOREIGN KEY ("tenant_id", "import_batch_id") REFERENCES "legacy_import_batches"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "historical_attachments"
  ADD CONSTRAINT "historical_attachments_tenant_id_import_batch_id_fkey"
  FOREIGN KEY ("tenant_id", "import_batch_id") REFERENCES "legacy_import_batches"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "historical_links"
  ADD CONSTRAINT "historical_links_tenant_id_import_batch_id_fkey"
  FOREIGN KEY ("tenant_id", "import_batch_id") REFERENCES "legacy_import_batches"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "legacy_import_batches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "legacy_import_batches" FORCE ROW LEVEL SECURITY;
CREATE POLICY "legacy_import_batches_tenant_isolation" ON "legacy_import_batches"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "legacy_record_maps" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "legacy_record_maps" FORCE ROW LEVEL SECURITY;
CREATE POLICY "legacy_record_maps_tenant_isolation" ON "legacy_record_maps"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

INSERT INTO permissions (key, description)
VALUES ('platform:legacy-import:read', 'Consultar lotes e mapas da migração do sistema antigo na plataforma.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'platform:legacy-import:read'
   AND r.key = 'super_admin'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
