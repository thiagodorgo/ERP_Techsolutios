BEGIN;

-- Reutiliza impound_presentation_versions_tenant_presentation_id_key.
ALTER TABLE impound_presentations
  ADD COLUMN legacy_closure_version_id uuid,
  ADD COLUMN legacy_notice_version_id uuid,
  ADD CONSTRAINT impound_presentations_legacy_closure_fk
    FOREIGN KEY (tenant_id, id, legacy_closure_version_id)
    REFERENCES impound_presentation_versions (tenant_id, presentation_id, id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT impound_presentations_legacy_notice_fk
    FOREIGN KEY (tenant_id, id, legacy_notice_version_id)
    REFERENCES impound_presentation_versions (tenant_id, presentation_id, id)
    ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE FUNCTION impound_presentations_validate_legacy_acts() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  evidence jsonb;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (OLD.legacy_closure_version_id IS NOT NULL AND NEW.legacy_closure_version_id IS DISTINCT FROM OLD.legacy_closure_version_id)
       OR (OLD.legacy_notice_version_id IS NOT NULL AND NEW.legacy_notice_version_id IS DISTINCT FROM OLD.legacy_notice_version_id) THEN
      RAISE EXCEPTION 'Legacy presentation links are immutable' USING ERRCODE = '55000';
    END IF;
  END IF;

  IF NEW.legacy_closure_version_id IS NULL AND NEW.legacy_notice_version_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.origin IS DISTINCT FROM 'LEGACY_IMPORT' THEN
    RAISE EXCEPTION 'Legacy presentation requires imported origin' USING ERRCODE = '23514';
  END IF;

  SELECT v.snapshot INTO evidence
  FROM impound_presentation_versions v
  WHERE v.tenant_id = NEW.tenant_id AND v.presentation_id = NEW.id
    AND v.id = COALESCE(NEW.legacy_closure_version_id, NEW.legacy_notice_version_id)
    AND v.kind = 'LEGACY_IMPORT';
  -- Só a versão 1 pode ser LEGACY_IMPORT. Os dois atos podem compartilhar essa versão.
  IF NOT FOUND OR (NEW.legacy_closure_version_id IS NOT NULL AND NEW.legacy_notice_version_id IS NOT NULL
                    AND NEW.legacy_closure_version_id <> NEW.legacy_notice_version_id) THEN
    RAISE EXCEPTION 'Invalid legacy presentation version' USING ERRCODE = '23514';
  END IF;
  IF NOT (evidence @> jsonb_build_object('origin', NEW.origin, 'legacySourceKey', NEW.legacy_source_key)) THEN
    RAISE EXCEPTION 'Invalid archived presentation origin' USING ERRCODE = '23514';
  END IF;
  IF NEW.legacy_closure_version_id IS NOT NULL AND NOT (
    (NEW.presented_at IS NOT NULL AND NEW.voided_at IS NULL AND evidence @> '{"closure":"PRESENTED"}')
    OR (NEW.voided_at IS NOT NULL AND NEW.presented_at IS NULL AND evidence @> '{"closure":"VOIDED"}')
  ) THEN
    RAISE EXCEPTION 'Invalid legacy closure' USING ERRCODE = '23514';
  END IF;
  IF NEW.legacy_notice_version_id IS NOT NULL AND NOT (evidence @> '{"notified":true}') THEN
    RAISE EXCEPTION 'Invalid legacy notice' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER impound_presentations_validate_legacy_acts
  BEFORE INSERT OR UPDATE ON impound_presentations
  FOR EACH ROW EXECUTE FUNCTION impound_presentations_validate_legacy_acts();

COMMIT;
