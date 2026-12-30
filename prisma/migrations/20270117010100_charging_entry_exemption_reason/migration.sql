BEGIN;

ALTER TABLE public.charge_entry_receipts
  ADD CONSTRAINT charge_entry_receipts_exemption_shape
  CHECK (
    (exempt AND exemption_reason IS NOT NULL AND char_length(exemption_reason) BETWEEN 5 AND 500)
    OR (NOT exempt AND exemption_reason IS NULL)
  );

COMMIT;
