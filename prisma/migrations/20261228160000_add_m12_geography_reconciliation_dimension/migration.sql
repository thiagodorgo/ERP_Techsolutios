BEGIN;

ALTER TABLE "legacy_reconciliation_results"
  DROP CONSTRAINT "legacy_reconciliation_results_dimension_check";

ALTER TABLE "legacy_reconciliation_results"
  ADD CONSTRAINT "legacy_reconciliation_results_dimension_check"
  CHECK ("dimension" IN ('counts', 'money', 'fiscal', 'media', 'parity', 'geography'));

COMMIT;
