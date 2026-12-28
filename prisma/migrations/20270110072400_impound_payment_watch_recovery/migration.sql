BEGIN;

ALTER TABLE impound_payment_refs
  ADD COLUMN recovery_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN recovery_claim_token uuid,
  ADD COLUMN recovery_claim_until timestamptz(6),
  ADD COLUMN recovery_cursor text,
  ADD COLUMN recovery_scan_target text,
  ADD COLUMN recovery_scan_from timestamptz(6),
  ADD COLUMN recovery_scan_through timestamptz(6),
  ADD COLUMN recovery_rearmed_at timestamptz(6),
  ADD COLUMN recovery_closed_at timestamptz(6),
  ADD COLUMN recovery_review_reason text,
  ADD CONSTRAINT impound_payment_refs_recovery_attempts_chk CHECK (recovery_attempts >= 0),
  ADD CONSTRAINT impound_payment_refs_recovery_claim_chk
    CHECK ((recovery_claim_token IS NULL) = (recovery_claim_until IS NULL)),
  ADD CONSTRAINT impound_payment_refs_recovery_scan_chk CHECK (
    num_nonnulls(recovery_cursor, recovery_scan_target, recovery_scan_from, recovery_scan_through) IN (0, 4)
    AND recovery_scan_from <= recovery_scan_through
  );

CREATE INDEX impound_payment_refs_recovery_due_idx
  ON impound_payment_refs (tenant_id, next_check_at, intent_id)
  WHERE next_check_at IS NOT NULL;

CREATE INDEX impound_payment_refs_recovery_rearm_idx
  ON impound_payment_refs (tenant_id, intent_id)
  WHERE provider = 'stripe' AND next_check_at IS NULL
    AND recovery_rearmed_at IS NULL AND recovery_closed_at IS NULL;

COMMIT;
