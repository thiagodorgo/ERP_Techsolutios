BEGIN;

ALTER TABLE impound_presentations
  ADD COLUMN presented_reason text,
  ADD COLUMN closure_proof_id uuid,
  ADD CONSTRAINT impound_presentations_closure_proof_fk FOREIGN KEY (tenant_id, closure_proof_id)
    REFERENCES attachments (tenant_id, id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT impound_presentations_closure_evidence_check CHECK (
    (presented_reason IS NULL OR (presented_at IS NOT NULL AND char_length(btrim(presented_reason)) BETWEEN 1 AND 500))
    AND (closure_proof_id IS NULL OR presented_at IS NOT NULL OR voided_at IS NOT NULL)
  );

ALTER TABLE process_notifications
  ADD COLUMN issue_proof_id uuid,
  ADD CONSTRAINT process_notifications_issue_proof_fk FOREIGN KEY (tenant_id, issue_proof_id)
    REFERENCES attachments (tenant_id, id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT process_notifications_issue_proof_check CHECK (issue_proof_id IS NULL OR status = 'ISSUED');

CREATE INDEX impound_presentations_closure_proof_idx
  ON impound_presentations (tenant_id, closure_proof_id) WHERE closure_proof_id IS NOT NULL;
CREATE INDEX process_notifications_issue_proof_idx
  ON process_notifications (tenant_id, issue_proof_id) WHERE issue_proof_id IS NOT NULL;

CREATE FUNCTION impound_presentations_require_closure_evidence() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (OLD.presented_at IS NOT NULL OR OLD.voided_at IS NOT NULL) THEN
    IF (NEW.presented_at, NEW.presented_by, NEW.presented_reason, NEW.voided_at,
        NEW.voided_by, NEW.void_reason, NEW.closure_proof_id)
       IS DISTINCT FROM (OLD.presented_at, OLD.presented_by, OLD.presented_reason, OLD.voided_at,
                         OLD.voided_by, OLD.void_reason, OLD.closure_proof_id) THEN
      RAISE EXCEPTION 'Recorded presentation closure evidence is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.presented_at IS NULL AND NEW.voided_at IS NULL THEN
    RETURN NEW;
  END IF;
  -- O fato do sistema antigo entra como veio, sem inventar autor, motivo ou
  -- comprovante. Só a criação importada; o fechamento posterior segue exigindo prova.
  IF TG_OP = 'INSERT' AND NEW.origin = 'LEGACY_IMPORT' THEN
    RETURN NEW;
  END IF;
  -- A custódia de retorno já fecha automaticamente a obrigação. O próprio
  -- dossiê RETURNED é a fonte do fechamento automático, que não é uma baixa manual.
  IF TG_OP = 'UPDATE' AND NEW.voided_at IS NULL AND NEW.closure_proof_id IS NULL
    AND NEW.presented_reason IS NULL AND EXISTS (
      SELECT 1 FROM impound_releases r
      WHERE r.tenant_id = NEW.tenant_id AND r.process_id = NEW.process_id
        AND r.id = NEW.release_id AND r.kind = 'FOR_REPAIR' AND r.status = 'RETURNED'
    ) THEN
    RETURN NEW;
  END IF;
  IF NEW.closure_proof_id IS NULL OR (
    NEW.presented_at IS NOT NULL AND (NEW.presented_by IS NULL OR NEW.presented_reason IS NULL)
  ) OR (
    NEW.voided_at IS NOT NULL AND (NEW.voided_by IS NULL OR NEW.void_reason IS NULL)
  ) THEN
    RAISE EXCEPTION 'Presentation closure requires an author, reason and stored proof' USING ERRCODE = '23514';
  END IF;
  PERFORM id FROM attachments
  WHERE tenant_id = NEW.tenant_id AND id = NEW.closure_proof_id
    AND entity_type = 'impound_presentation' AND entity_id = NEW.id AND status = 'stored' AND deleted_at IS NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Presentation closure proof does not belong to the act' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER impound_presentations_require_closure_evidence
  BEFORE INSERT OR UPDATE OF presented_at, presented_by, presented_reason, voided_at, voided_by, void_reason, closure_proof_id
  ON impound_presentations
  FOR EACH ROW EXECUTE FUNCTION impound_presentations_require_closure_evidence();

CREATE FUNCTION impound_retain_presentation_proof() RETURNS trigger
LANGUAGE plpgsql AS $retain_presentation_proof$
BEGIN
  IF EXISTS (
    SELECT 1 FROM impound_presentations p WHERE p.tenant_id = OLD.tenant_id AND p.closure_proof_id = OLD.id
  ) OR EXISTS (
    SELECT 1 FROM process_notifications n WHERE n.tenant_id = OLD.tenant_id AND n.issue_proof_id = OLD.id
  ) THEN
    RAISE EXCEPTION 'A presentation proof cannot be withdrawn from its act' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$retain_presentation_proof$;

CREATE TRIGGER impound_retain_presentation_proof
  BEFORE UPDATE OF status, deleted_at, entity_type, entity_id ON attachments
  FOR EACH ROW WHEN (
    OLD.entity_type IN ('impound_presentation', 'process_notification')
    AND (NEW.status, NEW.deleted_at, NEW.entity_type, NEW.entity_id)
      IS DISTINCT FROM (OLD.status, OLD.deleted_at, OLD.entity_type, OLD.entity_id)
  ) EXECUTE FUNCTION impound_retain_presentation_proof();

COMMIT;
