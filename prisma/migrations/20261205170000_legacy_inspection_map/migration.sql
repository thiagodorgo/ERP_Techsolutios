-- B-LEG-M02-15a — tabela de projeção das vistorias históricas.
-- Liga uma vistoria antiga (source_table + source_key) a um ChecklistRun gerado pelo importador M02.
-- Época, tipo de veículo e sentido (E/S) ficam no mapa para consulta histórica sem remontar payload.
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

  CONSTRAINT "legacy_inspection_maps_tenant_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants" ("id") ON DELETE RESTRICT,

  CONSTRAINT "legacy_inspection_maps_historical_record_fkey"
    FOREIGN KEY ("tenant_id", "historical_record_id")
    REFERENCES "historical_records" ("tenant_id", "id") ON DELETE RESTRICT,

  CONSTRAINT "legacy_inspection_maps_run_fkey"
    FOREIGN KEY ("tenant_id", "run_id")
    REFERENCES "checklist_runs" ("tenant_id", "id") ON DELETE RESTRICT,

  CONSTRAINT "legacy_inspection_maps_import_batch_fkey"
    FOREIGN KEY ("tenant_id", "import_batch_id")
    REFERENCES "legacy_import_batches" ("tenant_id", "id") ON DELETE RESTRICT,

  CONSTRAINT "legacy_inspection_maps_epoch_chk"
    CHECK ("epoch" IN ('pre_2020','y2020','y2021','y2022','y2023','y2024','y2025','undetermined')),

  CONSTRAINT "legacy_inspection_maps_vehicle_kind_chk"
    CHECK ("vehicle_kind" IN ('CAR','MOTORCYCLE','TRUCK','TRAILER','UNKNOWN')),

  CONSTRAINT "legacy_inspection_maps_direction_chk"
    CHECK ("direction" IS NULL OR "direction" IN ('E','S'))
);

-- UNIQUE tenant-first já coberto pelo constraint inline.
-- Índices de busca (tenant-first, como todo índice no sistema).
CREATE INDEX "legacy_inspection_maps_tenant_id_idx"
  ON "legacy_inspection_maps" ("tenant_id");
CREATE INDEX "legacy_inspection_maps_import_batch_id_idx"
  ON "legacy_inspection_maps" ("tenant_id", "import_batch_id");
CREATE INDEX "legacy_inspection_maps_run_id_idx"
  ON "legacy_inspection_maps" ("tenant_id", "run_id");
CREATE INDEX "legacy_inspection_maps_historical_record_id_idx"
  ON "legacy_inspection_maps" ("tenant_id", "historical_record_id");
CREATE INDEX "legacy_inspection_maps_epoch_vehicle_direction_idx"
  ON "legacy_inspection_maps" ("tenant_id", "epoch", "vehicle_kind", "direction");

-- RLS: isolamento por tenant.
ALTER TABLE "legacy_inspection_maps" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "legacy_inspection_maps" FORCE ROW LEVEL SECURITY;

CREATE POLICY "legacy_inspection_maps_tenant_isolation" ON "legacy_inspection_maps"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
