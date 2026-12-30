-- M14-10 10b.1: operational policy is independent of historical rollback phase.
-- Reversal before use: restore the previous gate and, in one transaction,
-- ALTER TABLE public.legacy_cutover_states DROP COLUMN operational_mode.
-- Do not reverse while any organization is in FROZEN_FOR_ROLLBACK: the old
-- gate cannot represent that state. Confirm with the operator before reversal.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.legacy_cutover_states
  ADD COLUMN operational_mode TEXT NOT NULL DEFAULT 'PRE_FREEZE',
  ADD CONSTRAINT legacy_cutover_states_operational_mode_chk CHECK (
    operational_mode IN ('PRE_FREEZE', 'PREPARING', 'FROZEN_FOR_LOAD', 'OPEN', 'FROZEN_FOR_ROLLBACK')
    AND (operational_mode <> 'PREPARING' OR phase = 'BEFORE_OPEN')
  );

-- Carry forward the policy of rows written before this column existed.
-- Fail the migration if the migration role cannot see all historical rows.
SET LOCAL row_security = off;
UPDATE public.legacy_cutover_states
SET operational_mode = CASE phase
  WHEN 'AFTER_OPEN' THEN 'OPEN'
  ELSE 'FROZEN_FOR_LOAD'
END
WHERE phase = 'AFTER_OPEN' OR t0 IS NOT NULL;

COMMIT;
