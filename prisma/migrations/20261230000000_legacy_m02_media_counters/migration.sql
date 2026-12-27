-- B-LEG-M02-15b-fix (PR-2, R5) — tabela legacy_m02_media_counters: par declarado × achado de cada
-- contador do legado M02, gravado por origem (sistema, tabela, chave da linha e coluna-contadora),
-- mesmo sem peça física. Nunca carrega caminho, chave de armazenamento ou binário.
-- Aditiva: nenhuma remoção, DELETE nem backfill. RLS ENABLE + FORCE e política única por
-- app.current_tenant_id no molde exato de 20261205170000_legacy_inspection_map.
-- Nomes e ações = o que prisma/schema.prisma declara (K12 de tests/cheque-title-link-migration-drill-db.test.ts
-- mede o drift); FKs tenant-first RESTRICT ON DELETE, CASCADE ON UPDATE, como em 20261201000000_add_legacy_archive.
BEGIN;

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