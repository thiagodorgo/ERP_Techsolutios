BEGIN;

ALTER TABLE public.impound_outbox_events
  ADD COLUMN confirmed_at TIMESTAMPTZ(6),
  ADD CONSTRAINT impound_outbox_events_confirmed_at_chk
    CHECK (confirmed_at IS NULL OR (status = 'SENT' AND isfinite(confirmed_at)));

CREATE FUNCTION public.impound_outbox_events_guard_confirmed_at() RETURNS trigger
  LANGUAGE plpgsql AS $guard$
BEGIN
  IF NEW.status = 'SENT' AND NEW.confirmed_at IS NULL
     AND (CASE WHEN TG_OP = 'INSERT' THEN true ELSE OLD.status <> 'SENT' END)
  THEN
    RAISE EXCEPTION 'impound outbox send requires confirmation time'
      USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'INSERT' THEN
    RETURN NEW;
  END IF;

  IF NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at
     AND (OLD.confirmed_at IS NOT NULL OR OLD.status NOT IN ('PENDING', 'FAILED') OR NEW.status <> 'SENT')
  THEN
    RAISE EXCEPTION 'impound outbox confirmation can only be recorded on first send'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$guard$;

CREATE TRIGGER impound_outbox_events_guard_confirmed_at
  BEFORE INSERT OR UPDATE OF status, confirmed_at ON public.impound_outbox_events
  FOR EACH ROW EXECUTE FUNCTION public.impound_outbox_events_guard_confirmed_at();

COMMIT;
