-- B-LEG-M02-15a — tabela de projeção das vistorias históricas.
-- Liga uma vistoria antiga (source_table + source_key) a um ChecklistRun gerado pelo importador M02.
-- Época, tipo de veículo e sentido (E/S) ficam no mapa para consulta histórica sem remontar payload.
--
-- NOMES E FORMA DOS OBJETOS = exatamente o que o prisma/schema.prisma declara, no padrão da migração
-- irmã 20261201170000_add_legacy_import_map (índices "<tabela>_<colunas>_idx"/"_key" como UNIQUE
-- INDEX, FKs "<tabela>_<colunas>_fkey" com ON DELETE RESTRICT ON UPDATE CASCADE). Qualquer divergência
-- de nome ou de ação aqui não aparece neste arquivo: aparece como DRIFT no `prisma migrate diff`, que
-- o K12 de tests/cheque-title-link-migration-drill-db.test.ts mede sentença a sentença.
-- O índice de (tenant_id, epoch, vehicle_kind, direction) tem 65 caracteres no nome canônico; o
-- Postgres corta em 63, então o nome escrito aqui já é o cortado (precedente: B-LEG-M14-02
-- "keep index names within postgres limit").
BEGIN;

CREATE TABLE "legacy_inspection_maps" (
  "id"                     UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id"              UUID NOT NULL,
  "source_system"          TEXT NOT NULL,
  "source_table"           TEXT NOT NULL,
  "source_key"             TEXT NOT NULL,
  "historical_record_id"   UUID,
  "run_id"                 UUID,
  "epoch"                  TEXT NOT NULL,
  "vehicle_kind"           TEXT NOT NULL,
  "direction"              TEXT,
  "import_batch_id"        UUID NOT NULL,
  "created_by"             UUID,
  "updated_by"             UUID,
  "created_at"             TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"             TIMESTAMPTZ(6) NOT NULL DEFAULT now(),

  CONSTRAINT "legacy_inspection_maps_pkey" PRIMARY KEY ("id"),

  CONSTRAINT "legacy_inspection_maps_origin_key"
    UNIQUE ("tenant_id", "source_system", "source_table", "source_key"),

  CONSTRAINT "legacy_inspection_maps_epoch_chk"
    CHECK ("epoch" IN ('pre_2020','y2020','y2021','y2022','y2023','y2024','y2025','undetermined')),

  CONSTRAINT "legacy_inspection_maps_vehicle_kind_chk"
    CHECK ("vehicle_kind" IN ('CAR','MOTORCYCLE','TRUCK','TRAILER','UNKNOWN')),

  CONSTRAINT "legacy_inspection_maps_direction_chk"
    CHECK ("direction" IS NULL OR "direction" IN ('E','S'))
);

-- Índices tenant-first, com os nomes que o schema.prisma gera. O UNIQUE (tenant_id, id) é o alvo das
-- FKs compostas que apontam para esta tabela.
CREATE UNIQUE INDEX "legacy_inspection_maps_tenant_id_id_key"
  ON "legacy_inspection_maps"("tenant_id", "id");
CREATE INDEX "legacy_inspection_maps_tenant_id_import_batch_id_idx"
  ON "legacy_inspection_maps"("tenant_id", "import_batch_id");
CREATE INDEX "legacy_inspection_maps_tenant_id_run_id_idx"
  ON "legacy_inspection_maps"("tenant_id", "run_id");
CREATE INDEX "legacy_inspection_maps_tenant_id_historical_record_id_idx"
  ON "legacy_inspection_maps"("tenant_id", "historical_record_id");
CREATE INDEX "legacy_inspection_maps_tenant_id_epoch_vehicle_kind_directi_idx"
  ON "legacy_inspection_maps"("tenant_id", "epoch", "vehicle_kind", "direction");

-- FKs tenant-first (a organização vem SEMPRE na frente), RESTRICT: nada de apagar histórico em cascata.
ALTER TABLE "legacy_inspection_maps"
  ADD CONSTRAINT "legacy_inspection_maps_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "legacy_inspection_maps"
  ADD CONSTRAINT "legacy_inspection_maps_tenant_id_historical_record_id_fkey"
  FOREIGN KEY ("tenant_id", "historical_record_id") REFERENCES "historical_records"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "legacy_inspection_maps"
  ADD CONSTRAINT "legacy_inspection_maps_tenant_id_run_id_fkey"
  FOREIGN KEY ("tenant_id", "run_id") REFERENCES "checklist_runs"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "legacy_inspection_maps"
  ADD CONSTRAINT "legacy_inspection_maps_tenant_id_import_batch_id_fkey"
  FOREIGN KEY ("tenant_id", "import_batch_id") REFERENCES "legacy_import_batches"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- RLS: isolamento por tenant.
ALTER TABLE "legacy_inspection_maps" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "legacy_inspection_maps" FORCE ROW LEVEL SECURITY;

CREATE POLICY "legacy_inspection_maps_tenant_isolation" ON "legacy_inspection_maps"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
