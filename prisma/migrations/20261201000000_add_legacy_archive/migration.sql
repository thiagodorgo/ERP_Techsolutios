-- B-LEG-M14-02 — arquivo histórico do sistema antigo. Migração somente aditiva: três tabelas novas,
-- índices tenant-first, FKs compostas para impedir vínculo cruzado e RLS ENABLE + FORCE. Nenhuma rota,
-- permissão ou carga real entra neste bloco.
-- O `import_batch_id` fica sem FK até o B-LEG-M14-04 criar `legacy_import_batches`.
-- Rollback manual (destrutivo, nunca automático): DROP TABLE historical_links, historical_attachments,
-- historical_records, nesta ordem, somente antes de qualquer carga e com autorização explícita.

BEGIN;

CREATE TABLE "historical_records" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "source_system" TEXT NOT NULL,
    "source_table" TEXT NOT NULL,
    "source_key" TEXT NOT NULL,
    "record_class" TEXT NOT NULL,
    "period_state" TEXT NOT NULL,
    "business_date" TIMESTAMPTZ(6),
    "payload" JSONB NOT NULL,
    "payload_schema_version" TEXT NOT NULL,
    "content_ref" TEXT,
    "integrity_sha256" TEXT,
    "import_batch_id" UUID,
    "imported_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "created_by" UUID,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "historical_records_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "historical_records_source_system_chk" CHECK (char_length(btrim("source_system")) BETWEEN 1 AND 100),
    CONSTRAINT "historical_records_source_table_chk" CHECK (char_length(btrim("source_table")) BETWEEN 1 AND 100),
    CONSTRAINT "historical_records_source_key_chk" CHECK (char_length(btrim("source_key")) BETWEEN 1 AND 512),
    CONSTRAINT "historical_records_record_class_chk"
      CHECK ("record_class" IN ('work', 'historical', 'both', 'test', 'structure_only')),
    CONSTRAINT "historical_records_period_state_chk"
      CHECK ("period_state" IN ('open', 'closed', 'undetermined')),
    CONSTRAINT "historical_records_payload_object_chk" CHECK (jsonb_typeof("payload") = 'object'),
    -- Defesa no banco: a projeção sanitizada não aceita, em nenhum nível e sem diferenciar caixa,
    -- campos de credencial, base64, caminho, bucket, storage key, conteúdo binário ou tenant externo.
    CONSTRAINT "historical_records_payload_keys_chk"
      CHECK (NOT jsonb_path_exists("payload",
        '$.** ? (@.type() == "object").keyvalue() ? (@.key like_regex "^(token|access[_-]?token|refresh[_-]?token|authorization|bearer|password|secret|bucket|storage[_-]?key|file[_-]?url|absolute[_-]?path|local[_-]?path|path|base64|file[_-]?data|binary|tenant[_-]?id)$" flag "i")')),
    CONSTRAINT "historical_records_schema_version_chk"
      CHECK ("payload_schema_version" ~ '^[a-z0-9_]+@[1-9][0-9]*$'),
    CONSTRAINT "historical_records_integrity_sha256_chk"
      CHECK ("integrity_sha256" IS NULL OR "integrity_sha256" ~ '^[a-f0-9]{64}$')
);

CREATE TABLE "historical_attachments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "historical_record_id" UUID,
    "source_table" TEXT NOT NULL,
    "source_column" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "storage_provider" TEXT,
    "storage_key" TEXT,
    "checksum_sha256" TEXT,
    "size_bytes" BIGINT,
    "status" TEXT NOT NULL,
    "manifest_ref" TEXT,
    "import_batch_id" UUID,
    "created_by" UUID,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "historical_attachments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "historical_attachments_source_table_chk" CHECK (char_length(btrim("source_table")) BETWEEN 1 AND 100),
    CONSTRAINT "historical_attachments_source_column_chk" CHECK (char_length(btrim("source_column")) BETWEEN 1 AND 100),
    CONSTRAINT "historical_attachments_kind_chk"
      CHECK ("kind" IN ('photo', 'signature', 'pdf', 'dfe_link', 'message_body', 'webhook_body')),
    CONSTRAINT "historical_attachments_status_chk"
      CHECK ("status" IN ('stored', 'missing', 'quarantine', 'scan_failed')),
    CONSTRAINT "historical_attachments_storage_provider_chk"
      CHECK ("storage_provider" IS NULL OR "storage_provider" IN ('local', 's3')),
    CONSTRAINT "historical_attachments_stored_chk"
      CHECK ("status" <> 'stored' OR
        ("storage_provider" IS NOT NULL AND "storage_key" IS NOT NULL AND
         "checksum_sha256" IS NOT NULL AND "size_bytes" IS NOT NULL)),
    CONSTRAINT "historical_attachments_storage_key_tenant_chk"
      CHECK ("storage_key" IS NULL OR "storage_key" ~ ('(^|/)' || "tenant_id"::text || '/')),
    CONSTRAINT "historical_attachments_checksum_chk"
      CHECK ("checksum_sha256" IS NULL OR "checksum_sha256" ~ '^[a-f0-9]{64}$'),
    CONSTRAINT "historical_attachments_size_bytes_chk" CHECK ("size_bytes" IS NULL OR "size_bytes" > 0)
);

CREATE TABLE "historical_links" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "historical_record_id" UUID NOT NULL,
    "target_entity_type" TEXT NOT NULL,
    "target_entity_id" UUID NOT NULL,
    "relation" TEXT NOT NULL,
    "match_confidence" TEXT NOT NULL,
    "import_batch_id" UUID,
    "created_by" UUID,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "historical_links_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "historical_links_target_entity_type_chk"
      CHECK (char_length(btrim("target_entity_type")) BETWEEN 1 AND 100),
    CONSTRAINT "historical_links_relation_chk" CHECK (char_length(btrim("relation")) BETWEEN 1 AND 100),
    CONSTRAINT "historical_links_match_confidence_chk"
      CHECK ("match_confidence" IN ('exact', 'by_rule', 'pending'))
);

CREATE UNIQUE INDEX "historical_records_tenant_id_id_key"
  ON "historical_records"("tenant_id", "id");
CREATE UNIQUE INDEX "historical_records_origin_key"
  ON "historical_records"("tenant_id", "source_table", "source_key");
CREATE INDEX "historical_records_tenant_id_source_table_business_date_idx"
  ON "historical_records"("tenant_id", "source_table", "business_date");
CREATE INDEX "historical_records_tenant_id_record_class_period_state_idx"
  ON "historical_records"("tenant_id", "record_class", "period_state");
CREATE INDEX "historical_records_tenant_id_import_batch_id_idx"
  ON "historical_records"("tenant_id", "import_batch_id");

CREATE UNIQUE INDEX "historical_attachments_tenant_id_id_key"
  ON "historical_attachments"("tenant_id", "id");
CREATE INDEX "historical_attachments_tenant_id_historical_record_id_idx"
  ON "historical_attachments"("tenant_id", "historical_record_id");
CREATE INDEX "historical_attachments_tenant_id_status_idx"
  ON "historical_attachments"("tenant_id", "status");
CREATE INDEX "historical_attachments_tenant_id_kind_idx"
  ON "historical_attachments"("tenant_id", "kind");
CREATE INDEX "historical_attachments_tenant_id_import_batch_id_idx"
  ON "historical_attachments"("tenant_id", "import_batch_id");

CREATE UNIQUE INDEX "historical_links_tenant_id_id_key"
  ON "historical_links"("tenant_id", "id");
CREATE UNIQUE INDEX "historical_links_target_key"
  ON "historical_links"("tenant_id", "historical_record_id", "target_entity_type", "target_entity_id", "relation");
CREATE INDEX "historical_links_tenant_id_target_entity_type_target_entity_id_idx"
  ON "historical_links"("tenant_id", "target_entity_type", "target_entity_id");
CREATE INDEX "historical_links_tenant_id_match_confidence_idx"
  ON "historical_links"("tenant_id", "match_confidence");
CREATE INDEX "historical_links_tenant_id_import_batch_id_idx"
  ON "historical_links"("tenant_id", "import_batch_id");

ALTER TABLE "historical_records"
  ADD CONSTRAINT "historical_records_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "historical_attachments"
  ADD CONSTRAINT "historical_attachments_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "historical_attachments"
  ADD CONSTRAINT "historical_attachments_tenant_id_historical_record_id_fkey"
  FOREIGN KEY ("tenant_id", "historical_record_id") REFERENCES "historical_records"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "historical_links"
  ADD CONSTRAINT "historical_links_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "historical_links"
  ADD CONSTRAINT "historical_links_tenant_id_historical_record_id_fkey"
  FOREIGN KEY ("tenant_id", "historical_record_id") REFERENCES "historical_records"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "historical_records" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "historical_records" FORCE ROW LEVEL SECURITY;
CREATE POLICY "historical_records_tenant_isolation" ON "historical_records"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "historical_attachments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "historical_attachments" FORCE ROW LEVEL SECURITY;
CREATE POLICY "historical_attachments_tenant_isolation" ON "historical_attachments"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "historical_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "historical_links" FORCE ROW LEVEL SECURITY;
CREATE POLICY "historical_links_tenant_isolation" ON "historical_links"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
