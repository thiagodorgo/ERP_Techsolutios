BEGIN;

-- A guarda antiga admitia combinações sem lastro. Pare antes do DDL se houver
-- cifras incompatíveis. O operador pode listar as linhas repetindo o predicado.
DO $preflight$
DECLARE
  discrepancias jsonb;
BEGIN
  SELECT jsonb_agg(jsonb_build_object('id', id, 'reason', reason, 'expected', expected_provider_fee_cents,
    'actual', actual_provider_fee_cents, 'difference', difference_cents))
  INTO discrepancias
  FROM billing_provider_reconciliations
  WHERE (
    (reason = 'provider_fee_missing' AND actual_provider_fee_cents IS NULL AND difference_cents IS NULL)
    OR (reason = 'provider_fee_mismatch' AND actual_provider_fee_cents IS NOT NULL AND actual_provider_fee_cents >= 0
      AND actual_provider_fee_cents <> expected_provider_fee_cents AND difference_cents IS NOT NULL
      AND difference_cents = actual_provider_fee_cents - expected_provider_fee_cents)
  ) IS NOT TRUE;
  IF discrepancias IS NOT NULL THEN
    RAISE EXCEPTION 'Tarifas legadas incompatíveis: %', discrepancias;
  END IF;
END $preflight$;

ALTER TABLE billing_provider_reconciliations
  ADD COLUMN fee_basis jsonb,
  ADD COLUMN fee_conflicts jsonb NOT NULL DEFAULT '[]'::jsonb,
  DROP CONSTRAINT billing_provider_reconciliations_reason_check,
  ADD CONSTRAINT billing_provider_reconciliations_reason_check CHECK (
    reason IN ('provider_fee_missing', 'provider_fee_matched', 'provider_fee_mismatch')
  ),
  ADD CONSTRAINT billing_provider_reconciliations_fee_check CHECK (
    (reason = 'provider_fee_missing' AND actual_provider_fee_cents IS NULL AND difference_cents IS NULL)
    OR (reason = 'provider_fee_matched' AND actual_provider_fee_cents IS NOT NULL
      AND actual_provider_fee_cents = expected_provider_fee_cents AND difference_cents IS NOT NULL AND difference_cents = 0)
    OR (reason = 'provider_fee_mismatch' AND actual_provider_fee_cents IS NOT NULL AND actual_provider_fee_cents >= 0
      AND actual_provider_fee_cents <> expected_provider_fee_cents AND difference_cents IS NOT NULL
      AND difference_cents = actual_provider_fee_cents - expected_provider_fee_cents)
  ),
  ADD CONSTRAINT billing_provider_reconciliations_basis_check CHECK (
    (fee_basis IS NULL OR jsonb_typeof(fee_basis) = 'object') AND jsonb_typeof(fee_conflicts) = 'array'
  );

COMMIT;

-- VOLTA: parar o produtor e executar o bloco abaixo somente antes da primeira
-- projeção. Após uso, conservar o esquema e voltar o código para preservar a trilha.
-- BEGIN;
-- LOCK TABLE billing_provider_reconciliations IN ACCESS EXCLUSIVE MODE;
-- DO $$ BEGIN
--   IF EXISTS (SELECT 1 FROM billing_provider_reconciliations
--     WHERE fee_basis IS NOT NULL OR fee_conflicts <> '[]'::jsonb OR reason = 'provider_fee_matched') THEN
--     RAISE EXCEPTION 'A volta descartaria lastro ou parecer';
--   END IF;
-- END $$;
-- ALTER TABLE billing_provider_reconciliations
--   DROP CONSTRAINT billing_provider_reconciliations_fee_check,
--   DROP CONSTRAINT billing_provider_reconciliations_basis_check,
--   DROP CONSTRAINT billing_provider_reconciliations_reason_check,
--   ADD CONSTRAINT billing_provider_reconciliations_reason_check CHECK (reason IN ('provider_fee_missing', 'provider_fee_mismatch')),
--   DROP COLUMN fee_basis, DROP COLUMN fee_conflicts;
-- COMMIT;
