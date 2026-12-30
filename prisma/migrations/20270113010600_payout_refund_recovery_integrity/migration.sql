BEGIN;

CREATE OR REPLACE FUNCTION payout_refund_check_complete() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  refund_key uuid;
  head_amount numeric;
  parts_amount numeric;
BEGIN
  IF TG_TABLE_NAME = 'payout_refunds' THEN
    refund_key := NEW.id;
  ELSE
    refund_key := NEW.refund_id;
  END IF;
  SELECT amount INTO STRICT head_amount FROM payout_refunds
    WHERE tenant_id = NEW.tenant_id AND id = refund_key FOR NO KEY UPDATE;
  SELECT COALESCE(SUM(p.amount), 0) + COALESCE(
    (SELECT SUM(h.amount) FROM payout_hold_refund_parts h
      WHERE h.tenant_id = NEW.tenant_id AND h.refund_id = refund_key), 0
  ) INTO parts_amount
  FROM payout_refund_parts p
  WHERE p.tenant_id = NEW.tenant_id AND p.refund_id = refund_key;
  IF parts_amount <> head_amount THEN
    RAISE EXCEPTION 'payout_refund_incomplete' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER payout_refund_allocation_completeness_trigger
  AFTER INSERT ON payout_refund_parts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payout_refund_check_complete();
CREATE CONSTRAINT TRIGGER payout_refund_hold_completeness_trigger
  AFTER INSERT ON payout_hold_refund_parts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payout_refund_check_complete();

CREATE OR REPLACE FUNCTION payout_refund_part_cap() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  refunded numeric;
  settled numeric;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM payout_allocations a
    JOIN payout_refunds r ON r.tenant_id = a.tenant_id AND r.charge_id = a.charge_id
    WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.allocation_id AND r.id = NEW.refund_id
  ) THEN
    RAISE EXCEPTION 'payout_refund_part_charge_mismatch' USING ERRCODE = '23514';
  END IF;
  PERFORM id FROM payout_allocations WHERE tenant_id = NEW.tenant_id AND id = NEW.allocation_id FOR UPDATE;
  SELECT COALESCE(SUM(p.amount), 0) INTO refunded FROM payout_refund_parts p
    WHERE p.tenant_id = NEW.tenant_id AND p.allocation_id = NEW.allocation_id;
  SELECT COALESCE(SUM(s.credited_amount), 0) INTO settled FROM payout_settlements s
    WHERE s.tenant_id = NEW.tenant_id AND s.allocation_id = NEW.allocation_id;
  IF refunded > settled THEN
    RAISE EXCEPTION 'payout_refund_part_exceeds_settled' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION payout_refund_check_completion_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  recovered numeric;
  equivalent_parts boolean;
BEGIN
  IF NEW.status <> 'REFUNDED' THEN
    RETURN NULL;
  END IF;
  WITH evidence AS (
    SELECT jsonb_array_elements(e.provider_evidence) AS proof
    FROM payout_outbox_events e
    WHERE e.tenant_id = NEW.tenant_id AND e.aggregate_type = 'refund' AND e.aggregate_id = NEW.id
      AND e.event_type = 'refund' AND e.status = 'SENT'
  ),
  expected_parts AS (
    SELECT 'payout-refund-part:' || id::text AS key FROM payout_refund_parts
      WHERE tenant_id = NEW.tenant_id AND refund_id = NEW.id
    UNION ALL
    SELECT 'payout-refund-part:' || id::text AS key FROM payout_hold_refund_parts
      WHERE tenant_id = NEW.tenant_id AND refund_id = NEW.id
  ),
  observed_parts AS (
    SELECT jsonb_array_elements_text(proof->'partKeys') AS key FROM evidence
  )
  SELECT COALESCE((SELECT SUM((proof->>'amountCents')::numeric) FROM evidence), 0),
    NOT EXISTS (SELECT key FROM expected_parts EXCEPT ALL SELECT key FROM observed_parts)
    AND NOT EXISTS (SELECT key FROM observed_parts EXCEPT ALL SELECT key FROM expected_parts)
  INTO recovered, equivalent_parts;
  IF recovered <> NEW.amount * 100 OR NOT equivalent_parts THEN
    RAISE EXCEPTION 'payout_refund_recovery_incomplete' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER payout_refund_recovery_completion_trigger
  AFTER INSERT OR UPDATE ON payout_refunds
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payout_refund_check_completion_evidence();

COMMIT;
