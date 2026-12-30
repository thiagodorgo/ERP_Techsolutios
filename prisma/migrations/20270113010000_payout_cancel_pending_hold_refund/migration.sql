BEGIN;

CREATE OR REPLACE FUNCTION payout_hold_draw_cap() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  drawn numeric;
  held numeric;
BEGIN
  SELECT COALESCE(SUM(h.amount), 0) + COALESCE(
    (SELECT SUM(r.released_amount) FROM payout_hold_releases r
      LEFT JOIN payout_outbox_events e ON e.tenant_id = r.tenant_id AND e.id = r.outbox_event_id
        AND e.aggregate_type = 'hold_release' AND e.aggregate_id = r.hold_id AND e.event_type = 'hold_release'
      WHERE r.tenant_id = NEW.tenant_id AND r.hold_id = NEW.hold_id
        AND (e.status IS DISTINCT FROM 'CANCELLED' OR NOT EXISTS (
          SELECT 1 FROM payout_holds terminal
          WHERE terminal.tenant_id = r.tenant_id AND terminal.id = r.hold_id AND terminal.status = 'CANCELLED'
        ))), 0
  ) INTO drawn
  FROM payout_hold_refund_parts h
  WHERE h.tenant_id = NEW.tenant_id AND h.hold_id = NEW.hold_id;
  SELECT amount INTO held FROM payout_holds WHERE tenant_id = NEW.tenant_id AND id = NEW.hold_id;
  IF drawn > held THEN
    RAISE EXCEPTION 'payout_hold_draw_exceeds_hold' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

COMMIT;
