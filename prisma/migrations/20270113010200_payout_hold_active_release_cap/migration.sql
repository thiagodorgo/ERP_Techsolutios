BEGIN;

CREATE OR REPLACE FUNCTION payout_hold_draw_cap() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  drawn numeric;
  held numeric;
BEGIN
  SELECT amount INTO STRICT held FROM payout_holds
    WHERE tenant_id = NEW.tenant_id AND id = NEW.hold_id FOR UPDATE;

  SELECT COALESCE(SUM(h.amount), 0) + COALESCE(
    (SELECT SUM(r.released_amount) FROM payout_hold_releases r
      WHERE r.tenant_id = NEW.tenant_id AND r.hold_id = NEW.hold_id AND r.cancelled_at IS NULL), 0
  ) INTO drawn
  FROM payout_hold_refund_parts h
  WHERE h.tenant_id = NEW.tenant_id AND h.hold_id = NEW.hold_id;

  IF drawn > held THEN
    RAISE EXCEPTION 'payout_hold_draw_exceeds_hold' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER payout_hold_release_draw_cap_trigger
  AFTER INSERT ON payout_hold_releases
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payout_hold_draw_cap();

COMMIT;
