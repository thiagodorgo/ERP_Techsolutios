BEGIN;

ALTER TABLE payout_outbox_events
  ADD COLUMN next_attempt_at timestamptz,
  ADD COLUMN lease_until timestamptz,
  ADD COLUMN claim_token uuid,
  ADD COLUMN operation_fingerprint text,
  ADD COLUMN provider_evidence jsonb,
  ADD CONSTRAINT payout_outbox_lease_complete_check CHECK ((claim_token IS NULL) = (lease_until IS NULL));

CREATE INDEX payout_outbox_dispatch_ready_idx ON payout_outbox_events (tenant_id, occurred_at, id)
  WHERE status = 'PENDING';
CREATE UNIQUE INDEX payout_outbox_yard_credit_unique ON payout_outbox_events
  (tenant_id, target, (provider_evidence->0->>'referenceHash'))
  WHERE status = 'SENT' AND event_type = 'hold_release' AND provider_evidence->0->>'role' = 'YARD';

CREATE OR REPLACE FUNCTION payout_hold_delivered_amount(hold_tenant uuid, hold_id uuid) RETURNS numeric
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(SUM(r.released_amount), 0) FROM payout_hold_releases r
  JOIN payout_outbox_events e ON e.tenant_id = r.tenant_id AND e.id = r.outbox_event_id
  WHERE r.tenant_id = hold_tenant AND r.hold_id = payout_hold_delivered_amount.hold_id
    AND r.cancelled_at IS NULL AND e.status = 'SENT' AND e.provider_evidence IS NOT NULL
$$;

CREATE FUNCTION payout_outbox_check_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('SENT', 'FAILED', 'CANCELLED') AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'payout_outbox_terminal' USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'SENT' THEN
    IF jsonb_typeof(NEW.provider_evidence) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'payout_outbox_evidence_required' USING ERRCODE = '23514';
    END IF;
    IF jsonb_array_length(NEW.provider_evidence) = 0 OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(NEW.provider_evidence) AS evidence
      WHERE NOT COALESCE((evidence->>'referenceHash') ~ '^[0-9a-f]{64}$', false)
    ) THEN
      RAISE EXCEPTION 'payout_outbox_evidence_required' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.provider_evidence IS NOT NULL THEN
    RAISE EXCEPTION 'payout_outbox_evidence_unexpected' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER payout_outbox_evidence_trigger BEFORE UPDATE ON payout_outbox_events
  FOR EACH ROW EXECUTE FUNCTION payout_outbox_check_evidence();

CREATE FUNCTION payout_outbox_check_release_completion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.event_type = 'hold_release' AND NEW.status = 'SENT' AND NOT EXISTS (
    SELECT 1 FROM payout_hold_releases r
    JOIN payout_holds h ON h.tenant_id = r.tenant_id AND h.id = r.hold_id
    WHERE r.tenant_id = NEW.tenant_id AND r.outbox_event_id = NEW.id AND r.hold_id = NEW.aggregate_id
      AND r.cancelled_at IS NULL AND h.status = 'RELEASED' AND h.remaining_amount = 0
      AND jsonb_array_length(NEW.provider_evidence) = 1
      AND CASE WHEN r.yard_amount > 0 THEN
        NEW.provider_evidence->0->>'role' = 'YARD'
        AND (NEW.provider_evidence->0->>'amountCents')::numeric = r.yard_amount * 100
      ELSE
        NEW.provider_evidence->0->>'role' = 'MANAGER'
        AND (NEW.provider_evidence->0->>'amountCents')::numeric = r.released_amount * 100
      END
  ) THEN
    RAISE EXCEPTION 'payout_outbox_release_incomplete' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER payout_outbox_release_completion_trigger
  AFTER UPDATE ON payout_outbox_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payout_outbox_check_release_completion();

COMMIT;
