BEGIN;

-- O papel de migração deve conseguir ler o conjunto inteiro. Um papel
-- sujeito à RLS falha aqui em vez de produzir um backfill parcial.
SET LOCAL row_security = off;

ALTER TABLE impound_presentations
  ADD COLUMN notification_id uuid;

LOCK TABLE process_notifications IN SHARE ROW EXCLUSIVE MODE;

CREATE TEMP TABLE presentation_notice_backfill ON COMMIT DROP AS
SELECT p.tenant_id, p.id AS presentation_id, n.id AS notification_id
FROM impound_presentations p
JOIN process_notifications n
  ON n.tenant_id = p.tenant_id
 AND n.process_id = p.process_id
 AND n.kind = 'REPAIR_PRESENTATION_OVERDUE'
 AND date_trunc('milliseconds', n.due_at) = date_trunc('milliseconds', p.due_at);

DO $$
DECLARE
  ambiguous_notices bigint;
  ambiguous_presentations bigint;
  linked_count bigint;
  expected_count bigint;
BEGIN
  SELECT count(*) INTO ambiguous_notices FROM (
    SELECT tenant_id, notification_id
    FROM presentation_notice_backfill
    GROUP BY tenant_id, notification_id
    HAVING count(*) > 1
  ) ambiguous;
  SELECT count(*) INTO ambiguous_presentations FROM (
    SELECT tenant_id, presentation_id
    FROM presentation_notice_backfill
    GROUP BY tenant_id, presentation_id
    HAVING count(*) > 1
  ) ambiguous;
  IF ambiguous_notices > 0 OR ambiguous_presentations > 0 THEN
    RAISE EXCEPTION 'Ambiguous repair presentation notices: notices=%, presentations=%',
      ambiguous_notices, ambiguous_presentations;
  END IF;

  SELECT count(*) INTO expected_count FROM presentation_notice_backfill;
  UPDATE impound_presentations p
  SET notification_id = match.notification_id
  FROM presentation_notice_backfill match
  WHERE p.tenant_id = match.tenant_id AND p.id = match.presentation_id;
  GET DIAGNOSTICS linked_count = ROW_COUNT;
  IF linked_count <> expected_count THEN
    RAISE EXCEPTION 'Repair presentation notice backfill mismatch: expected=%, linked=%',
      expected_count, linked_count;
  END IF;
END
$$;

ALTER TABLE impound_presentations
  ADD CONSTRAINT impound_presentations_tenant_notification_key
    UNIQUE (tenant_id, notification_id),
  ADD CONSTRAINT impound_presentations_tenant_process_notification_fk
    FOREIGN KEY (tenant_id, process_id, notification_id)
    REFERENCES process_notifications (tenant_id, process_id, id)
    ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
