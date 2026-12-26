BEGIN;

-- Existing duplicate groups remain intact and visible. New rows participate in the index.
ALTER TABLE yard_areas ADD COLUMN enforce_top_name_unique boolean NOT NULL DEFAULT true;
UPDATE yard_areas AS area
SET enforce_top_name_unique = false
WHERE area.parent_id IS NULL
  AND EXISTS (
    SELECT 1 FROM yard_areas AS other
    WHERE other.tenant_id = area.tenant_id AND other.yard_id = area.yard_id
      AND other.parent_id IS NULL AND other.name = area.name AND other.id <> area.id
  );
CREATE UNIQUE INDEX yard_areas_parent_name_unique
  ON yard_areas (tenant_id, yard_id, name)
  WHERE parent_id IS NULL AND enforce_top_name_unique;

COMMIT;
