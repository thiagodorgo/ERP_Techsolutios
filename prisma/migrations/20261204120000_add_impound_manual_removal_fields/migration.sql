BEGIN;

ALTER TABLE "impound_processes"
  ADD COLUMN "seal_number" TEXT,
  ADD COLUMN "engine_number" TEXT,
  ADD COLUMN "removal_called_time" TEXT,
  ADD COLUMN "removal_arrival_time" TEXT,
  ADD COLUMN "removal_distance_km" NUMERIC(12, 3),
  ADD COLUMN "removal_origin_city" TEXT,
  ADD COLUMN "removal_destination_city" TEXT;

ALTER TABLE "impound_processes"
  ADD CONSTRAINT "impound_processes_called_time_format_ck"
    CHECK ("removal_called_time" IS NULL OR "removal_called_time" ~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'),
  ADD CONSTRAINT "impound_processes_arrival_time_format_ck"
    CHECK ("removal_arrival_time" IS NULL OR "removal_arrival_time" ~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'),
  ADD CONSTRAINT "impound_processes_distance_nonnegative_ck"
    CHECK ("removal_distance_km" IS NULL OR "removal_distance_km" >= 0);

COMMIT;
