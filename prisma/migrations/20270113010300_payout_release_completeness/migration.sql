BEGIN;

ALTER TABLE payout_hold_releases
  ADD COLUMN yard_amount numeric(12,2),
  ADD COLUMN manager_residual_amount numeric(12,2);

CREATE FUNCTION payout_release_check_complete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.yard_amount IS NULL OR NEW.manager_residual_amount IS NULL
     OR NOT (NEW.yard_amount >= 0 AND NEW.yard_amount < 'NaN'::numeric)
     OR NOT (NEW.manager_residual_amount >= 0 AND NEW.manager_residual_amount < 'NaN'::numeric)
     OR NEW.yard_amount + NEW.manager_residual_amount <> NEW.released_amount
  THEN
    RAISE EXCEPTION 'payout_release_incomplete' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER payout_release_completeness_trigger
  AFTER INSERT ON payout_hold_releases
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payout_release_check_complete();

COMMIT;
