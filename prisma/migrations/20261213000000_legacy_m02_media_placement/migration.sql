-- B-LEG-M02-15b-fix — persistência da mídia M02: etapa, posição, dono e contador declarado × achado.
-- Aditiva: colunas nulas em historical_attachments e a tabela legacy_m02_media_counters; nenhuma remoção de objeto,
-- DELETE nem backfill de conteúdo. RLS ENABLE + FORCE no molde da migração irmã
-- 20261205170000_legacy_inspection_map. Nomes e ações = o que prisma/schema.prisma declara, no padrão
-- da migração 20261201000000_add_legacy_archive (FK RESTRICT/CASCADE, índices <tabela>_<colunas>_idx).
-- O drift é medido pelo K12 (tests/cheque-title-link-migration-drill-db.test.ts).
BEGIN;

ALTER TABLE "historical_attachments"
  ADD COLUMN "process_id" UUID,
  ADD COLUMN "stage" TEXT,
  ADD COLUMN "position" TEXT;

ALTER TABLE "historical_attachments"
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

CREATE TABLE "legacy_m02_media_counters" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "source_system" TEXT NOT NULL,
    "source_table" TEXT NOT NULL,
    "source_key" TEXT NOT NULL,
    "counter_column" TEXT NOT NULL,
    "declared_count" INTEGER NOT NULL,
    "found_count" INTEGER NOT NULL,
    "process_id" UUID,
    "historical_record_id" UUID,
    "import_batch_id" UUID NOT NULL,
    "created_by" UUID,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),

    CONSTRAINT "legacy_m02_media_counters_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "legacy_m02_media_counters_origin_key"
      UNIQUE ("tenant_id", "source_system", "source_table", "source_key", "counter_column"),
    CONSTRAINT "legacy_m02_media_counters_declared_count_chk"
      CHECK ("declared_count" >= 0),
    CONSTRAINT "legacy_m02_media_counters_found_count_chk"
      CHECK ("found_count" >= 0),
    CONSTRAINT "legacy_m02_media_counters_owner_chk"
      CHECK ("process_id" IS NULL OR "historical_record_id" IS NULL)
);

CREATE UNIQUE INDEX "legacy_m02_media_counters_tenant_id_id_key"
  ON "legacy_m02_media_counters"("tenant_id", "id");
CREATE INDEX "legacy_m02_media_counters_tenant_id_process_id_idx"
  ON "legacy_m02_media_counters"("tenant_id", "process_id");
CREATE INDEX "legacy_m02_media_counters_tenant_id_historical_record_id_idx"
  ON "legacy_m02_media_counters"("tenant_id", "historical_record_id");
CREATE INDEX "legacy_m02_media_counters_tenant_id_import_batch_id_idx"
  ON "legacy_m02_media_counters"("tenant_id", "import_batch_id");

ALTER TABLE "legacy_m02_media_counters"
  ADD CONSTRAINT "legacy_m02_media_counters_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "legacy_m02_media_counters"
  ADD CONSTRAINT "legacy_m02_media_counters_tenant_id_process_id_fkey"
  FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "legacy_m02_media_counters"
  ADD CONSTRAINT "legacy_m02_media_counters_tenant_id_historical_record_id_fkey"
  FOREIGN KEY ("tenant_id", "historical_record_id") REFERENCES "historical_records"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "legacy_m02_media_counters"
  ADD CONSTRAINT "legacy_m02_media_counters_tenant_id_import_batch_id_fkey"
  FOREIGN KEY ("tenant_id", "import_batch_id") REFERENCES "legacy_import_batches"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "legacy_m02_media_counters" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "legacy_m02_media_counters" FORCE ROW LEVEL SECURITY;

CREATE POLICY "legacy_m02_media_counters_tenant_isolation" ON "legacy_m02_media_counters"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;