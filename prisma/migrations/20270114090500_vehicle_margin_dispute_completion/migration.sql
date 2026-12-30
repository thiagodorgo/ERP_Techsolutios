BEGIN;

ALTER TABLE vehicle_margin_dispute_events
  ADD COLUMN details jsonb,
  DROP CONSTRAINT vehicle_margin_dispute_events_phase_check,
  ADD CONSTRAINT vehicle_margin_dispute_events_phase_check
    CHECK (phase IN ('open', 'won', 'lost', 'loss_pending', 'loss_evidence')),
  ADD CONSTRAINT vehicle_margin_dispute_details_check CHECK (
    (details IS NULL OR jsonb_typeof(details) = 'object')
    AND (phase NOT IN ('loss_pending', 'loss_evidence') OR details IS NOT NULL)
    AND (phase NOT IN ('open', 'won') OR details IS NULL)
  );

ALTER TABLE vehicle_margin_return_requests
  ADD COLUMN provider_returned_cents bigint,
  ADD COLUMN return_evidence text,
  DROP CONSTRAINT vehicle_margin_return_requests_dispatch_state_check,
  ADD CONSTRAINT vehicle_margin_return_requests_dispatch_state_check
    CHECK (dispatch_state IN ('awaiting_evidence', 'satisfied', 'ready', 'dispatching', 'uncertain', 'sent')),
  ADD CONSTRAINT vehicle_margin_return_evidence_check CHECK (
    (provider_returned_cents IS NULL) = (return_evidence IS NULL)
    AND (provider_returned_cents IS NULL OR provider_returned_cents BETWEEN 0 AND amount_cents)
    AND (return_evidence IS NULL OR length(btrim(return_evidence)) BETWEEN 1 AND 200)
    AND (dispatch_state <> 'awaiting_evidence' OR
      (channel = 'separate_fee' AND provider_returned_cents IS NULL))
    AND (dispatch_state = 'satisfied') =
      (provider_returned_cents IS NOT NULL AND provider_returned_cents = amount_cents)
  );

CREATE FUNCTION vehicle_margin_return_guard_evidence() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.provider_returned_cents IS DISTINCT FROM NEW.provider_returned_cents OR
     OLD.return_evidence IS DISTINCT FROM NEW.return_evidence OR
     (OLD.dispatch_state IS DISTINCT FROM NEW.dispatch_state AND
       (OLD.dispatch_state IN ('awaiting_evidence', 'satisfied') OR
        NEW.dispatch_state IN ('awaiting_evidence', 'satisfied'))) THEN
    IF OLD.dispatch_state <> 'awaiting_evidence' OR
       NEW.dispatch_state NOT IN ('ready', 'satisfied') OR
       NEW.provider_returned_cents IS NULL THEN
      RAISE EXCEPTION 'vehicle_margin_return_evidence_immutable' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER vehicle_margin_return_evidence_trigger
BEFORE UPDATE ON vehicle_margin_return_requests
FOR EACH ROW EXECUTE FUNCTION vehicle_margin_return_guard_evidence();

COMMIT;
