BEGIN;

ALTER TABLE public."process_charges"
  ADD COLUMN "cap_base_quantity" DECIMAL(20,6);

-- NOT VALID preserva as linhas históricas, cuja ordem de lançamento não pode ser reconstruída.
-- O PostgreSQL ainda aplica o predicado a todo INSERT/UPDATE novo.
ALTER TABLE public."process_charges"
  ADD CONSTRAINT "process_charges_item_cap_base_required"
  CHECK (
    "service_catalog_id" IS NULL
    OR "informed_quantity" IS NULL
    OR "cap_base_quantity" IS NOT NULL
  )
  NOT VALID;

CREATE OR REPLACE FUNCTION public."process_charges_cap_base_immutable"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."cap_base_quantity" IS DISTINCT FROM OLD."cap_base_quantity" THEN
    RAISE EXCEPTION 'process_charges.cap_base_quantity is immutable'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "process_charges_cap_base_immutable"
BEFORE UPDATE ON public."process_charges"
FOR EACH ROW
EXECUTE FUNCTION public."process_charges_cap_base_immutable"();

COMMIT;
