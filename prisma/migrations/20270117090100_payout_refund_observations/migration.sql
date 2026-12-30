BEGIN;

-- NULL identifies a row from before observation tracking. The first claim adopts any old token.
ALTER TABLE payout_outbox_events ADD COLUMN refund_observation_tokens uuid[];
ALTER TABLE payout_outbox_events ALTER COLUMN refund_observation_tokens SET DEFAULT '{}'::uuid[];

CREATE OR REPLACE FUNCTION payout_check_refusal_dispatch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'PENDING' OR OLD.claim_token IS NULL OR OLD.lease_until IS NULL
     OR OLD.operation_fingerprint IS DISTINCT FROM 'refund_refused_once'
     OR NEW.operation_fingerprint IS DISTINCT FROM OLD.operation_fingerprint
     OR cardinality(OLD.refund_observation_tokens) IS DISTINCT FROM 0
     OR cardinality(NEW.refund_observation_tokens) IS DISTINCT FROM 0
     OR NEW.last_error IS DISTINCT FROM 'recipient_recovery_refused'
     OR NEW.claim_token IS NOT NULL OR NEW.attempts < 2 THEN
    RAISE EXCEPTION 'payout_refusal_requires_recheck' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

COMMIT;
