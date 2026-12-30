-- Reversão antes do uso: suspender o produtor, confirmar que não há PREPARING
-- nem histórico de transições e, em transação, remover as duas colunas.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.legacy_cutover_states
  ADD COLUMN prepared_at TIMESTAMPTZ(6),
  ADD COLUMN policy_version INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT legacy_cutover_states_policy_version_chk CHECK (policy_version >= 0),
  ADD CONSTRAINT legacy_cutover_states_preparing_chk CHECK (
    operational_mode <> 'PREPARING'
    OR (phase = 'BEFORE_OPEN' AND t0 IS NULL AND prepared_at IS NOT NULL)
  );

-- Instante do banco para novas preparações, sem fabricar data para registros antigos.
ALTER TABLE public.legacy_cutover_states
  ALTER COLUMN prepared_at SET DEFAULT clock_timestamp();

COMMIT;
