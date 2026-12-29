BEGIN;

ALTER TABLE payout_charges
  ADD COLUMN cancelled_at timestamptz(6),
  ADD COLUMN cancelled_by uuid,
  ADD COLUMN cancel_reason text,
  ADD CONSTRAINT payout_charges_cancellation_audit_check CHECK (
    (status = 'CANCELLED' AND cancelled_at IS NOT NULL AND isfinite(cancelled_at)
      AND cancelled_by IS NOT NULL AND cancel_reason IS NOT DISTINCT FROM 'reissue')
    OR (status <> 'CANCELLED' AND cancelled_at IS NULL AND cancelled_by IS NULL AND cancel_reason IS NULL)
  );

ALTER TABLE impound_payment_intents ADD COLUMN cancelled_in_xact xid8;

CREATE OR REPLACE FUNCTION payout_track_intent_cancellation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.cancelled_in_xact := NULL;
  ELSIF OLD.status = 'cancel_requested' AND NEW.status = 'cancelled' THEN
    NEW.cancelled_in_xact := pg_current_xact_id();
  ELSE
    NEW.cancelled_in_xact := OLD.cancelled_in_xact;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payout_track_intent_cancellation
  BEFORE INSERT OR UPDATE ON impound_payment_intents
  FOR EACH ROW EXECUTE FUNCTION payout_track_intent_cancellation();

CREATE OR REPLACE FUNCTION payout_assert_reissue_cancellable(
  org_id uuid, payment_id uuid, dossier_id uuid, reservation_id uuid, sent boolean
) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM impound_payment_intents i
  WHERE i.tenant_id = org_id AND i.id = payment_id AND i.process_id = dossier_id
    AND i.status = 'cancelled' AND i.cancel_reason = 'cancel'
    AND i.paid_amount = 0 AND i.applied_amount = 0 AND i.held_amount = 0 AND i.refunded_amount = 0
    AND (NOT sent OR i.cancelled_in_xact = pg_current_xact_id())
  FOR UPDATE OF i;
  IF NOT FOUND
    OR EXISTS (
      SELECT 1 FROM impound_payment_receipts r WHERE r.tenant_id = org_id AND r.intent_id = payment_id
    )
    OR EXISTS (
      SELECT 1 FROM impound_payment_ledgers l
      WHERE l.tenant_id = org_id AND l.intent_id = payment_id AND l.status = 'SETTLED'
    )
    OR EXISTS (
      SELECT 1 FROM payout_settlements s JOIN payout_allocations a
        ON a.tenant_id = s.tenant_id AND a.id = s.allocation_id
      WHERE a.tenant_id = org_id AND a.charge_id = reservation_id
    ) THEN
    RAISE EXCEPTION 'payout_reissue_reservation_not_cancellable' USING ERRCODE = '23514';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION payout_preserve_ledger_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF TG_TABLE_NAME = 'payout_holds' THEN
      IF NEW."status" = 'DUE' AND NEW."remaining_amount" = NEW."amount" THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'payout_hold_initial_state_incoherent' USING ERRCODE = '23514';
    END IF;
    IF NEW."status" IS DISTINCT FROM 'CALCULATED' THEN
      RAISE EXCEPTION 'payout_ledger_initial_state_incoherent' USING ERRCODE = '23514', DETAIL = TG_TABLE_NAME;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.status = 'CANCELLED' AND OLD.status <> 'CANCELLED' THEN
    IF TG_TABLE_NAME = 'payout_charges' AND OLD.status IN ('CALCULATED', 'SENT')
       AND (to_jsonb(NEW) - ARRAY['status', 'updated_at', 'cancelled_at', 'cancelled_by', 'cancel_reason']) =
           (to_jsonb(OLD) - ARRAY['status', 'updated_at', 'cancelled_at', 'cancelled_by', 'cancel_reason']) THEN
      PERFORM payout_assert_reissue_cancellable(OLD.tenant_id, OLD.intent_id, OLD.process_id, OLD.id, OLD.status = 'SENT');
      RETURN NEW;
    ELSIF TG_TABLE_NAME = 'payout_allocations' AND OLD.status IN ('CALCULATED', 'SENT')
       AND (to_jsonb(NEW) - ARRAY['status', 'recipient_kind']) = (to_jsonb(OLD) - ARRAY['status', 'recipient_kind']) THEN
      PERFORM payout_assert_reissue_cancellable(OLD.tenant_id, OLD.intent_id, OLD.process_id, OLD.charge_id, OLD.status = 'SENT');
      RETURN NEW;
    ELSIF TG_TABLE_NAME = 'payout_holds' AND OLD.status = 'DUE'
       AND (to_jsonb(NEW) - 'status') = (to_jsonb(OLD) - 'status') THEN
      PERFORM payout_assert_reissue_cancellable(OLD.tenant_id, OLD.intent_id, OLD.process_id, OLD.charge_id, false);
      RETURN NEW;
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME IN ('payout_charges', 'payout_allocations') THEN
    IF (to_jsonb(NEW) - ARRAY['status', 'updated_at', 'recipient_kind']) =
       (to_jsonb(OLD) - ARRAY['status', 'updated_at', 'recipient_kind']) THEN
      IF NEW."status" IS NOT DISTINCT FROM OLD."status"
         OR (OLD."status" = 'CALCULATED' AND NEW."status" = 'SENT') THEN
        RETURN NEW;
      END IF;
      IF TG_TABLE_NAME = 'payout_allocations' AND OLD."status" = 'SENT' AND NEW."status" = 'SETTLED'
         AND EXISTS (
           SELECT 1 FROM payout_settlements s
           WHERE s.tenant_id = OLD.tenant_id AND s.allocation_id = OLD.id
         ) THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'payout_ledger_status_transition_invalid' USING ERRCODE = '23514', DETAIL = TG_TABLE_NAME;
    END IF;
  END IF;
  RAISE EXCEPTION 'payout_ledger_history_immutable' USING ERRCODE = '23514';
END;
$$;

CREATE OR REPLACE FUNCTION "payout_charge_assert_balance"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target_charge uuid;
  charge_row "payout_charges"%ROWTYPE;
  part "payout_allocations"%ROWTYPE;
  direct_recipient_id uuid;
  allocations_total numeric;
  manager_total numeric;
  yard_total numeric;
  holds_total numeric;
  margin_total numeric;
  residual_count bigint;
  direct_account_eligible boolean := false;
  rule_count bigint;
  hold_count bigint;
  counted_hold_status text;
  expected_yard_total numeric;
BEGIN
  IF TG_TABLE_NAME = 'payout_charges' THEN
    target_charge := NEW."id";
  ELSE
    target_charge := NEW."charge_id";
  END IF;

  SELECT * INTO STRICT charge_row FROM "payout_charges"
    WHERE "tenant_id" = NEW."tenant_id" AND "id" = target_charge
    FOR NO KEY UPDATE;

  IF EXISTS (
    SELECT 1 FROM payout_allocations a WHERE a.tenant_id = NEW.tenant_id AND a.charge_id = target_charge
      AND (a.status = 'CANCELLED') <> (charge_row.status = 'CANCELLED')
  ) OR EXISTS (
    SELECT 1 FROM payout_holds h WHERE h.tenant_id = NEW.tenant_id AND h.charge_id = target_charge
      AND (h.status = 'CANCELLED') <> (charge_row.status = 'CANCELLED')
  ) THEN
    RAISE EXCEPTION 'payout_reissue_reservation_incomplete' USING ERRCODE = '23514';
  END IF;
  -- A baixa tira a retenção do saldo a pagar, sem perder o saldo histórico do retrato.
  counted_hold_status := CASE WHEN charge_row.status = 'CANCELLED' THEN 'CANCELLED' ELSE 'DUE' END;

  SELECT COALESCE(SUM("amount"), 0),
         COALESCE(SUM("amount") FILTER (WHERE "kind" = 'PLATFORM_MARGIN'), 0),
         COALESCE(SUM("amount") FILTER (WHERE "kind" = 'RESIDUAL'), 0),
         COALESCE(SUM("amount") FILTER (WHERE "kind" = 'RULE'), 0),
         COUNT(*) FILTER (WHERE "kind" = 'RESIDUAL'),
         COUNT(*) FILTER (WHERE "kind" = 'RULE')
    INTO allocations_total, margin_total, manager_total, yard_total, residual_count,
         rule_count
    FROM "payout_allocations"
    WHERE "tenant_id" = NEW."tenant_id" AND "charge_id" = target_charge;
  SELECT COALESCE(SUM("remaining_amount"), 0), COUNT(*) INTO holds_total, hold_count
    FROM "payout_holds"
    WHERE "tenant_id" = NEW."tenant_id" AND "charge_id" = target_charge AND "status" = counted_hold_status;

  IF EXISTS (
    SELECT 1 FROM "payout_holds" h
    WHERE h."tenant_id" = NEW."tenant_id" AND h."charge_id" = target_charge AND h."status" = counted_hold_status
      AND ((charge_row."rule_id" IS NULL AND h."due_recipient_id" IS NOT NULL)
        OR (charge_row."rule_id" IS NOT NULL AND h."due_recipient_id" IS NULL))
  ) THEN
    RAISE EXCEPTION 'payout_charge_beneficiary_unbalanced' USING ERRCODE = '23514';
  END IF;

  IF residual_count <> 1 OR margin_total <> charge_row."platform_margin_amount"
     OR holds_total > charge_row."distributable_base_amount"
     OR allocations_total + holds_total + charge_row."gateway_fee_amount" <> charge_row."gross_amount" THEN
    RAISE EXCEPTION 'payout_charge_unbalanced' USING ERRCODE = '23514';
  END IF;

  direct_recipient_id := (charge_row."rule_snapshot" ->> 'recipientId')::uuid;

  IF NOT charge_row."yard_active" AND EXISTS (
    SELECT 1 FROM "payout_allocations"
    WHERE "tenant_id" = NEW."tenant_id" AND "charge_id" = target_charge AND "kind" = 'RULE'
  ) THEN
    RAISE EXCEPTION 'inactive_yard_has_rule' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "payout_holds" h JOIN "payout_allocations" a
      ON a."tenant_id" = h."tenant_id" AND a."charge_id" = h."charge_id" AND a."kind" = 'RULE'
    WHERE h."tenant_id" = NEW."tenant_id" AND h."charge_id" = target_charge AND h."status" = counted_hold_status
      AND (a."recipient_id" = h."due_recipient_id" OR a."profile_id" IS NULL
        OR h."reason" <> 'PENDING_ACCOUNT' OR NOT (charge_row."rule_accounts" ? h."due_recipient_id"::text))
  ) THEN
    RAISE EXCEPTION 'payout_rule_hold_incoherent' USING ERRCODE = '23514';
  END IF;

  IF charge_row."profile_id" IS NOT NULL THEN
    expected_yard_total := charge_row."distributable_base_amount";
  ELSE
    direct_account_eligible := COALESCE(
      charge_row."rule_accounts" -> direct_recipient_id::text ->> 'reason' = 'ELIGIBLE', false
    );
    IF direct_account_eligible THEN
      expected_yard_total := ROUND(charge_row."distributable_base_amount" * (charge_row."rule_snapshot" ->> 'percentage')::numeric / 100, 2);
    ELSE
      expected_yard_total := charge_row."distributable_base_amount";
    END IF;
  END IF;

  yard_total := yard_total + holds_total;
  IF yard_total <> expected_yard_total
     OR manager_total <> charge_row."service_due_amount" - charge_row."gateway_fee_amount" - expected_yard_total THEN
    RAISE EXCEPTION 'payout_charge_base_unbalanced' USING ERRCODE = '23514';
  END IF;

  IF (charge_row."profile_id" IS NULL AND (rule_count > 1 OR hold_count > 1))
     OR EXISTS (
       SELECT 1
       FROM "payout_holds" h
       WHERE h."tenant_id" = NEW."tenant_id" AND h."charge_id" = target_charge AND h."status" = counted_hold_status
         AND (
           h."reason" <> CASE
             WHEN NOT charge_row."yard_active" THEN 'YARD_INACTIVE'
             WHEN charge_row."rule_id" IS NULL THEN 'NO_RULE'
             ELSE 'PENDING_ACCOUNT'
           END
           OR (charge_row."rule_id" IS NOT NULL AND charge_row."profile_id" IS NULL
             AND h."due_recipient_id" IS DISTINCT FROM direct_recipient_id)
           OR (h."due_recipient_id" IS NOT NULL
             AND NOT (charge_row."rule_accounts" ? h."due_recipient_id"::text))
         )
     ) THEN
    RAISE EXCEPTION 'payout_charge_beneficiary_unbalanced' USING ERRCODE = '23514';
  END IF;

  FOR part IN SELECT * FROM "payout_allocations"
    WHERE "tenant_id" = NEW."tenant_id" AND "charge_id" = target_charge AND "kind" = 'RULE'
  LOOP
    PERFORM "payout_check_rule"(charge_row, part);
  END LOOP;
  IF charge_row."profile_id" IS NULL AND direct_account_eligible AND rule_count <> 1 THEN
    RAISE EXCEPTION 'payout_rule_account_incoherent' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "payout_holds" h
    WHERE h."tenant_id" = NEW."tenant_id" AND h."charge_id" = target_charge AND h."status" = counted_hold_status
      AND h."basis_reason" = 'ELIGIBLE'
  ) THEN
    RAISE EXCEPTION 'payout_hold_account_eligible' USING ERRCODE = '23514';
  END IF;

  IF charge_row."profile_id" IS NOT NULL AND EXISTS (
    WITH shares AS (
      SELECT key::uuid AS "recipient_id",
             FLOOR(expected_yard_total * (value ->> 'percentage')::numeric) AS cents,
             ROW_NUMBER() OVER (ORDER BY (value ->> 'percentage')::numeric DESC,
               date_trunc('milliseconds', (value ->> 'enteredProfileAt')::timestamptz),
               (value ->> 'entrySeq')::bigint) AS residual_order
      FROM jsonb_each(charge_row."rule_accounts")
    ), expected AS (
      -- Same floor and remainder order as allocatePayoutCents, in integer cents.
      SELECT "recipient_id",
             cents + CASE WHEN residual_order <= expected_yard_total * 100 - SUM(cents) OVER ()
                          THEN 1 ELSE 0 END AS cents
      FROM shares
    ), posted AS (
      SELECT "recipient_id", "amount" * 100 AS cents
      FROM "payout_allocations"
      WHERE "tenant_id" = NEW."tenant_id" AND "charge_id" = target_charge AND "kind" = 'RULE'
      UNION ALL
      SELECT "due_recipient_id", "remaining_amount" * 100
      FROM "payout_holds"
      WHERE "tenant_id" = NEW."tenant_id" AND "charge_id" = target_charge AND "status" = counted_hold_status
    )
    SELECT 1 FROM expected FULL JOIN posted USING ("recipient_id")
    WHERE COALESCE(posted.cents, 0) <> COALESCE(expected.cents, 0)
  ) THEN
    RAISE EXCEPTION 'payout_charge_beneficiary_unbalanced' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER payout_hold_cancellation_deferred
  AFTER UPDATE ON payout_holds
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payout_charge_assert_balance();

COMMIT;

-- ROLLBACK (before use; aborts if cancellation history exists).
-- BEGIN;
-- SET LOCAL row_security = off;
--
-- DO $$
-- BEGIN
--   IF EXISTS (SELECT 1 FROM payout_charges WHERE status = 'CANCELLED') THEN
--     RAISE EXCEPTION 'payout_reissue_rollback_would_remove_history' USING ERRCODE = '23514';
--   END IF;
-- END;
-- $$;
--
-- DROP TRIGGER payout_hold_cancellation_deferred ON payout_holds;
--
-- CREATE OR REPLACE FUNCTION "payout_charge_assert_balance"() RETURNS trigger LANGUAGE plpgsql AS $$
-- DECLARE
--   target_charge uuid;
--   charge_row "payout_charges"%ROWTYPE;
--   part "payout_allocations"%ROWTYPE;
--   direct_recipient_id uuid;
--   allocations_total numeric;
--   manager_total numeric;
--   yard_total numeric;
--   holds_total numeric;
--   margin_total numeric;
--   residual_count bigint;
--   direct_account_eligible boolean := false;
--   rule_count bigint;
--   hold_count bigint;
--   expected_yard_total numeric;
-- BEGIN
--   IF TG_TABLE_NAME = 'payout_charges' THEN
--     target_charge := NEW."id";
--   ELSE
--     target_charge := NEW."charge_id";
--   END IF;
--
--   SELECT * INTO STRICT charge_row FROM "payout_charges"
--     WHERE "tenant_id" = NEW."tenant_id" AND "id" = target_charge
--     FOR NO KEY UPDATE;
--
--   SELECT COALESCE(SUM("amount"), 0),
--          COALESCE(SUM("amount") FILTER (WHERE "kind" = 'PLATFORM_MARGIN'), 0),
--          COALESCE(SUM("amount") FILTER (WHERE "kind" = 'RESIDUAL'), 0),
--          COALESCE(SUM("amount") FILTER (WHERE "kind" = 'RULE'), 0),
--          COUNT(*) FILTER (WHERE "kind" = 'RESIDUAL'),
--          COUNT(*) FILTER (WHERE "kind" = 'RULE')
--     INTO allocations_total, margin_total, manager_total, yard_total, residual_count,
--          rule_count
--     FROM "payout_allocations"
--     WHERE "tenant_id" = NEW."tenant_id" AND "charge_id" = target_charge;
--   SELECT COALESCE(SUM("remaining_amount"), 0), COUNT(*) INTO holds_total, hold_count
--     FROM "payout_holds"
--     WHERE "tenant_id" = NEW."tenant_id" AND "charge_id" = target_charge AND "status" = 'DUE';
--
--   IF EXISTS (
--     SELECT 1 FROM "payout_holds" h
--     WHERE h."tenant_id" = NEW."tenant_id" AND h."charge_id" = target_charge AND h."status" = 'DUE'
--       AND ((charge_row."rule_id" IS NULL AND h."due_recipient_id" IS NOT NULL)
--         OR (charge_row."rule_id" IS NOT NULL AND h."due_recipient_id" IS NULL))
--   ) THEN
--     RAISE EXCEPTION 'payout_charge_beneficiary_unbalanced' USING ERRCODE = '23514';
--   END IF;
--
--   IF residual_count <> 1 OR margin_total <> charge_row."platform_margin_amount"
--      OR holds_total > charge_row."distributable_base_amount"
--      OR allocations_total + holds_total + charge_row."gateway_fee_amount" <> charge_row."gross_amount" THEN
--     RAISE EXCEPTION 'payout_charge_unbalanced' USING ERRCODE = '23514';
--   END IF;
--
--   direct_recipient_id := (charge_row."rule_snapshot" ->> 'recipientId')::uuid;
--
--   IF NOT charge_row."yard_active" AND EXISTS (
--     SELECT 1 FROM "payout_allocations"
--     WHERE "tenant_id" = NEW."tenant_id" AND "charge_id" = target_charge AND "kind" = 'RULE'
--   ) THEN
--     RAISE EXCEPTION 'inactive_yard_has_rule' USING ERRCODE = '23514';
--   END IF;
--
--   IF EXISTS (
--     SELECT 1
--     FROM "payout_holds" h JOIN "payout_allocations" a
--       ON a."tenant_id" = h."tenant_id" AND a."charge_id" = h."charge_id" AND a."kind" = 'RULE'
--     WHERE h."tenant_id" = NEW."tenant_id" AND h."charge_id" = target_charge AND h."status" = 'DUE'
--       AND (a."recipient_id" = h."due_recipient_id" OR a."profile_id" IS NULL
--         OR h."reason" <> 'PENDING_ACCOUNT' OR NOT (charge_row."rule_accounts" ? h."due_recipient_id"::text))
--   ) THEN
--     RAISE EXCEPTION 'payout_rule_hold_incoherent' USING ERRCODE = '23514';
--   END IF;
--
--   IF charge_row."profile_id" IS NOT NULL THEN
--     expected_yard_total := charge_row."distributable_base_amount";
--   ELSE
--     direct_account_eligible := COALESCE(
--       charge_row."rule_accounts" -> direct_recipient_id::text ->> 'reason' = 'ELIGIBLE', false
--     );
--     IF direct_account_eligible THEN
--       expected_yard_total := ROUND(charge_row."distributable_base_amount" * (charge_row."rule_snapshot" ->> 'percentage')::numeric / 100, 2);
--     ELSE
--       expected_yard_total := charge_row."distributable_base_amount";
--     END IF;
--   END IF;
--
--   yard_total := yard_total + holds_total;
--   IF yard_total <> expected_yard_total
--      OR manager_total <> charge_row."service_due_amount" - charge_row."gateway_fee_amount" - expected_yard_total THEN
--     RAISE EXCEPTION 'payout_charge_base_unbalanced' USING ERRCODE = '23514';
--   END IF;
--
--   IF (charge_row."profile_id" IS NULL AND (rule_count > 1 OR hold_count > 1))
--      OR EXISTS (
--        SELECT 1
--        FROM "payout_holds" h
--        WHERE h."tenant_id" = NEW."tenant_id" AND h."charge_id" = target_charge AND h."status" = 'DUE'
--          AND (
--            h."reason" <> CASE
--              WHEN NOT charge_row."yard_active" THEN 'YARD_INACTIVE'
--              WHEN charge_row."rule_id" IS NULL THEN 'NO_RULE'
--              ELSE 'PENDING_ACCOUNT'
--            END
--            OR (charge_row."rule_id" IS NOT NULL AND charge_row."profile_id" IS NULL
--              AND h."due_recipient_id" IS DISTINCT FROM direct_recipient_id)
--            OR (h."due_recipient_id" IS NOT NULL
--              AND NOT (charge_row."rule_accounts" ? h."due_recipient_id"::text))
--          )
--      ) THEN
--     RAISE EXCEPTION 'payout_charge_beneficiary_unbalanced' USING ERRCODE = '23514';
--   END IF;
--
--   FOR part IN SELECT * FROM "payout_allocations"
--     WHERE "tenant_id" = NEW."tenant_id" AND "charge_id" = target_charge AND "kind" = 'RULE'
--   LOOP
--     PERFORM "payout_check_rule"(charge_row, part);
--   END LOOP;
--   IF charge_row."profile_id" IS NULL AND direct_account_eligible AND rule_count <> 1 THEN
--     RAISE EXCEPTION 'payout_rule_account_incoherent' USING ERRCODE = '23514';
--   END IF;
--
--   IF EXISTS (
--     SELECT 1 FROM "payout_holds" h
--     WHERE h."tenant_id" = NEW."tenant_id" AND h."charge_id" = target_charge AND h."status" = 'DUE'
--       AND h."basis_reason" = 'ELIGIBLE'
--   ) THEN
--     RAISE EXCEPTION 'payout_hold_account_eligible' USING ERRCODE = '23514';
--   END IF;
--
--   IF charge_row."profile_id" IS NOT NULL AND EXISTS (
--     WITH shares AS (
--       SELECT key::uuid AS "recipient_id",
--              FLOOR(expected_yard_total * (value ->> 'percentage')::numeric) AS cents,
--              ROW_NUMBER() OVER (ORDER BY (value ->> 'percentage')::numeric DESC,
--                date_trunc('milliseconds', (value ->> 'enteredProfileAt')::timestamptz),
--                (value ->> 'entrySeq')::bigint) AS residual_order
--       FROM jsonb_each(charge_row."rule_accounts")
--     ), expected AS (
--       -- Same floor and remainder order as allocatePayoutCents, in integer cents.
--       SELECT "recipient_id",
--              cents + CASE WHEN residual_order <= expected_yard_total * 100 - SUM(cents) OVER ()
--                           THEN 1 ELSE 0 END AS cents
--       FROM shares
--     ), posted AS (
--       SELECT "recipient_id", "amount" * 100 AS cents
--       FROM "payout_allocations"
--       WHERE "tenant_id" = NEW."tenant_id" AND "charge_id" = target_charge AND "kind" = 'RULE'
--       UNION ALL
--       SELECT "due_recipient_id", "remaining_amount" * 100
--       FROM "payout_holds"
--       WHERE "tenant_id" = NEW."tenant_id" AND "charge_id" = target_charge AND "status" = 'DUE'
--     )
--     SELECT 1 FROM expected FULL JOIN posted USING ("recipient_id")
--     WHERE COALESCE(posted.cents, 0) <> COALESCE(expected.cents, 0)
--   ) THEN
--     RAISE EXCEPTION 'payout_charge_beneficiary_unbalanced' USING ERRCODE = '23514';
--   END IF;
--   RETURN NULL;
-- END;
-- $$;
--
-- CREATE OR REPLACE FUNCTION payout_preserve_ledger_history() RETURNS trigger LANGUAGE plpgsql AS $$
-- BEGIN
--   IF TG_OP = 'INSERT' THEN
--     IF TG_TABLE_NAME = 'payout_holds' THEN
--       IF NEW."status" = 'DUE' AND NEW."remaining_amount" = NEW."amount" THEN
--         RETURN NEW;
--       END IF;
--       RAISE EXCEPTION 'payout_hold_initial_state_incoherent' USING ERRCODE = '23514';
--     END IF;
--     IF NEW."status" IS DISTINCT FROM 'CALCULATED' THEN
--       RAISE EXCEPTION 'payout_ledger_initial_state_incoherent' USING ERRCODE = '23514', DETAIL = TG_TABLE_NAME;
--     END IF;
--     RETURN NEW;
--   END IF;
--
--   IF TG_OP = 'UPDATE' AND TG_TABLE_NAME IN ('payout_charges', 'payout_allocations') THEN
--     IF (to_jsonb(NEW) - ARRAY['status', 'updated_at', 'recipient_kind']) =
--        (to_jsonb(OLD) - ARRAY['status', 'updated_at', 'recipient_kind']) THEN
--       IF NEW."status" IS NOT DISTINCT FROM OLD."status"
--          OR (OLD."status" = 'CALCULATED' AND NEW."status" = 'SENT') THEN
--         RETURN NEW;
--       END IF;
--       IF TG_TABLE_NAME = 'payout_allocations' AND OLD."status" = 'SENT' AND NEW."status" = 'SETTLED'
--          AND EXISTS (
--            SELECT 1 FROM payout_settlements s
--            WHERE s.tenant_id = OLD.tenant_id AND s.allocation_id = OLD.id
--          ) THEN
--         RETURN NEW;
--       END IF;
--       RAISE EXCEPTION 'payout_ledger_status_transition_invalid' USING ERRCODE = '23514', DETAIL = TG_TABLE_NAME;
--     END IF;
--   END IF;
--   RAISE EXCEPTION 'payout_ledger_history_immutable' USING ERRCODE = '23514';
-- END;
-- $$;
--
-- DROP FUNCTION payout_assert_reissue_cancellable(uuid, uuid, uuid, uuid, boolean);
-- DROP TRIGGER payout_track_intent_cancellation ON impound_payment_intents;
-- DROP FUNCTION payout_track_intent_cancellation();
-- ALTER TABLE impound_payment_intents DROP COLUMN cancelled_in_xact;
-- ALTER TABLE payout_charges
--   DROP CONSTRAINT payout_charges_cancellation_audit_check,
--   DROP COLUMN cancelled_at,
--   DROP COLUMN cancelled_by,
--   DROP COLUMN cancel_reason;
--
-- COMMIT;
