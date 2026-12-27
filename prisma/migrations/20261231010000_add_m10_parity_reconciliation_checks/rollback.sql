-- Volta manual antes da primeira geração M10. Com resultados incompatíveis,
-- mantenha os CHECKs novos e reverta apenas a aplicação. Nunca descarte resultados.
BEGIN;

ALTER TABLE "legacy_reconciliation_results"
  DROP CONSTRAINT "legacy_reconciliation_results_dimension_check",
  DROP CONSTRAINT "legacy_reconciliation_results_status_check",
  ADD CONSTRAINT "legacy_reconciliation_results_dimension_check"
    CHECK ("dimension" IN ('counts', 'money', 'fiscal', 'media', 'parity', 'geography')),
  ADD CONSTRAINT "legacy_reconciliation_results_status_check"
    CHECK ("status" IN ('ready', 'blocked'));

COMMIT;
