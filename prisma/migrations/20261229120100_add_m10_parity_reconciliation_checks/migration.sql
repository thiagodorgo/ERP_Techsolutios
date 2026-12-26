-- Volta manual: suspenda a geração M10 e execute rollback.sql com ON_ERROR_STOP.
-- Se existirem resultados incompatíveis, a validação aborta a volta e preserva os dados.
BEGIN;

ALTER TABLE "legacy_reconciliation_results"
  DROP CONSTRAINT "legacy_reconciliation_results_dimension_check",
  DROP CONSTRAINT "legacy_reconciliation_results_status_check",
  ADD CONSTRAINT "legacy_reconciliation_results_dimension_check" CHECK (
    "dimension" IN ('counts', 'money', 'fiscal', 'media', 'parity', 'geography')
    OR (
      "report_version" = 'm10_parity@1'
      AND "dimension" IN ('map_integrity', 'field_parity')
    )
  ),
  ADD CONSTRAINT "legacy_reconciliation_results_status_check" CHECK (
    "status" IN ('ready', 'blocked')
    OR (
      "status" = 'ok'
      AND "report_version" = 'm10_parity@1'
      AND "dimension" IN ('map_integrity', 'field_parity')
    )
  );

COMMIT;
