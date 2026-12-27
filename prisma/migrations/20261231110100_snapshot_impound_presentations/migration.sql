BEGIN;
SET LOCAL row_security = off;

LOCK TABLE impound_presentations, impound_presentation_versions IN ACCESS EXCLUSIVE MODE;

ALTER TABLE impound_presentations ADD CONSTRAINT impound_presentations_tenant_process_id_key
  UNIQUE (tenant_id, process_id, id);

ALTER TABLE impound_presentation_versions
  ADD COLUMN process_id uuid,
  ADD COLUMN version integer,
  ADD COLUMN kind text,
  ADD COLUMN snapshot jsonb,
  ADD COLUMN previous_version_id uuid,
  ALTER COLUMN reason DROP NOT NULL,
  ALTER COLUMN recorded_by DROP NOT NULL;

ALTER TABLE impound_presentation_versions DISABLE TRIGGER impound_presentation_versions_block_mutation;

CREATE TEMP TABLE impound_presentation_backfill ON COMMIT DROP AS
SELECT v.id, v.tenant_id, v.presentation_id, v.previous_due_at, v.due_at,
       p.process_id, p.due_at AS current_due_at, p.version AS current_version,
       row_number() OVER chronology AS ordinal,
       count(*) OVER (PARTITION BY v.tenant_id, v.presentation_id) AS correction_count,
       lag(v.id) OVER chronology AS predecessor_id,
       lag(v.due_at) OVER chronology AS predecessor_due_at
FROM impound_presentation_versions v
JOIN impound_presentations p ON p.tenant_id = v.tenant_id AND p.id = v.presentation_id
WINDOW chronology AS (PARTITION BY v.tenant_id, v.presentation_id ORDER BY v.recorded_at, v.id);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM impound_presentation_backfill
    WHERE current_version <> correction_count + 1
       OR (ordinal > 1 AND previous_due_at IS DISTINCT FROM predecessor_due_at)
       OR (ordinal = correction_count AND due_at IS DISTINCT FROM current_due_at)
  ) OR EXISTS (
    SELECT 1 FROM impound_presentations p WHERE p.version > 1 AND NOT EXISTS (
      SELECT 1 FROM impound_presentation_backfill v
      WHERE v.tenant_id = p.tenant_id AND v.presentation_id = p.id
    )
  ) THEN
    RAISE EXCEPTION 'Inconsistent historical impound presentation versions';
  END IF;
END
$$;

-- Only the old deadline ledger can prove the historic deadline. Other fields
-- were never captured and are left absent instead of copying current data.
INSERT INTO impound_presentation_versions (
  tenant_id, presentation_id, process_id, version, kind, snapshot,
  previous_due_at, due_at, recorded_by, recorded_at
)
SELECT p.tenant_id, p.id, p.process_id, 1, CASE WHEN p.origin = 'LEGACY_IMPORT' THEN 'LEGACY_IMPORT' ELSE 'ORIGINAL' END,
       jsonb_build_object('dueAt', to_char(d.value AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
       d.value, d.value, p.created_by, p.created_at
FROM impound_presentations p
LEFT JOIN impound_presentation_backfill v
  ON v.tenant_id = p.tenant_id AND v.presentation_id = p.id AND v.ordinal = 1
CROSS JOIN LATERAL (SELECT coalesce(v.previous_due_at, p.due_at) AS value) d;

UPDATE impound_presentation_versions v
SET process_id = b.process_id,
    version = b.ordinal + 1,
    kind = 'CORRECTION',
    snapshot = jsonb_build_object('dueAt', to_char(b.due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
    previous_version_id = coalesce(b.predecessor_id, original.id)
FROM impound_presentation_backfill b
JOIN impound_presentation_versions original
  ON original.tenant_id = b.tenant_id AND original.presentation_id = b.presentation_id AND original.version = 1
WHERE v.tenant_id = b.tenant_id AND v.id = b.id;

ALTER TABLE impound_presentation_versions ENABLE TRIGGER impound_presentation_versions_block_mutation;

ALTER TABLE impound_presentation_versions
  ALTER COLUMN process_id SET NOT NULL,
  ALTER COLUMN version SET NOT NULL,
  ALTER COLUMN kind SET NOT NULL,
  ALTER COLUMN snapshot SET NOT NULL,
  ADD CONSTRAINT impound_presentation_versions_tenant_presentation_version_key UNIQUE (tenant_id, presentation_id, version),
  ADD CONSTRAINT impound_presentation_versions_tenant_presentation_id_key UNIQUE (tenant_id, presentation_id, id),
  ADD CONSTRAINT impound_presentation_versions_process_fk FOREIGN KEY (tenant_id, process_id, presentation_id)
    REFERENCES impound_presentations (tenant_id, process_id, id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT impound_presentation_versions_previous_fk FOREIGN KEY (tenant_id, presentation_id, previous_version_id)
    REFERENCES impound_presentation_versions (tenant_id, presentation_id, id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT impound_presentation_versions_kind_check CHECK (
    (kind IN ('ORIGINAL', 'LEGACY_IMPORT') AND version = 1 AND previous_version_id IS NULL AND reason IS NULL)
    OR (kind = 'CORRECTION' AND version > 1 AND previous_version_id IS NOT NULL AND reason IS NOT NULL AND recorded_by IS NOT NULL)
  ),
  ADD CONSTRAINT impound_presentation_versions_snapshot_check CHECK (jsonb_typeof(snapshot) = 'object');
CREATE INDEX impound_presentation_versions_tenant_presentation_version_idx
  ON impound_presentation_versions (tenant_id, presentation_id, version DESC);

CREATE FUNCTION impound_presentations_record_original() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO impound_presentation_versions (
    tenant_id, presentation_id, process_id, version, kind, snapshot,
    previous_due_at, due_at, recorded_by, recorded_at
  )
  SELECT NEW.tenant_id, NEW.id, NEW.process_id, 1, CASE WHEN NEW.origin = 'LEGACY_IMPORT' THEN 'LEGACY_IMPORT' ELSE 'ORIGINAL' END,
    jsonb_build_object(
      'vehiclePlate', p.vehicle_plate, 'vehicleBrand', p.vehicle_brand, 'vehicleModel', p.vehicle_model,
      'vehicleColor', p.vehicle_color, 'vehicleChassis', p.vehicle_chassis, 'vehicleRenavam', p.vehicle_renavam,
      'ownerName', coalesce(owner.snapshot->>'displayName', p.owner_name),
      'ownerDocument', owner.snapshot->>'documentKey',
      'ownerCnh', jsonb_path_query_first(owner.snapshot, '$.documents[*] ? (@.type == "CNH")')->>'value',
      'ownerPhone', jsonb_path_query_first(owner.snapshot, '$.contacts[*] ? (@.kind == "PHONE")')->>'phone',
      'ownerPostalCode', coalesce(address.value->>'postalCode', p.owner_postal_code),
      'ownerStreet', coalesce(address.value->>'street', p.owner_street),
      'ownerNumber', coalesce(address.value->>'number', p.owner_number),
      'ownerComplement', coalesce(address.value->>'complement', p.owner_complement),
      'ownerNeighborhood', coalesce(address.value->>'neighborhood', p.owner_neighborhood),
      'ownerCity', coalesce(address.value->>'city', p.owner_city),
      'ownerState', coalesce(address.value->>'state', p.owner_state),
      'releasedAt', to_char(r.released_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'dueAt', to_char(NEW.due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    ),
    NEW.due_at, NEW.due_at, NEW.created_by, NEW.created_at
  FROM impound_processes p
  JOIN impound_releases r ON r.tenant_id = p.tenant_id AND r.process_id = p.id AND r.id = NEW.release_id
  LEFT JOIN LATERAL (
    SELECT role.snapshot FROM process_party_roles role
    WHERE role.tenant_id = p.tenant_id AND role.process_id = p.id AND role.role = 'OWNER' AND role.ended_at IS NULL
    ORDER BY role.effective_at DESC, role.id DESC LIMIT 1
  ) owner ON true
  CROSS JOIN LATERAL (
    SELECT jsonb_path_query_first(owner.snapshot, '$.contacts[*] ? (@.kind == "ADDRESS")') AS value
  ) address
  WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.process_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Presentation original requires its process and release';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER impound_presentations_record_original
  AFTER INSERT ON impound_presentations
  FOR EACH ROW EXECUTE FUNCTION impound_presentations_record_original();

COMMIT;
