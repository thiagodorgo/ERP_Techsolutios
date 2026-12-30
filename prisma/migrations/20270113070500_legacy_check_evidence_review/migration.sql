BEGIN;

ALTER TABLE legacy_billed_period_checks
  ADD COLUMN previous_evidence_settled_amount numeric(14, 2),
  ADD CONSTRAINT legacy_billed_period_checks_previous_evidence_amount_positive
    CHECK (previous_evidence_settled_amount > 0);

COMMIT;
