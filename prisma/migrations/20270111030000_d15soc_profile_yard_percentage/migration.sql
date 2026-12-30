BEGIN;

-- NULL preserves the calculation of profile rules published before this migration.
ALTER TABLE "payout_rules" ADD COLUMN "yard_percentage" DECIMAL(9, 6);
ALTER TABLE "payout_rules" ADD CONSTRAINT "payout_rules_yard_percentage_check"
  CHECK ("yard_percentage" IS NULL OR ("profile_id" IS NOT NULL AND "yard_percentage" BETWEEN 0 AND 100));

CREATE FUNCTION "payout_rules_guard_yard_percentage"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."profile_id" IS NOT NULL AND NEW."version" > 0 AND NEW."yard_percentage" IS NULL THEN
      RAISE EXCEPTION 'payout_yard_percentage_required' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."yard_percentage" IS DISTINCT FROM OLD."yard_percentage"
      OR NEW."profile_id" IS DISTINCT FROM OLD."profile_id" THEN
    RAISE EXCEPTION 'payout_rule_content_is_immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "payout_rules_yard_percentage_trigger"
  BEFORE INSERT OR UPDATE ON "payout_rules"
  FOR EACH ROW EXECUTE FUNCTION "payout_rules_guard_yard_percentage"();

-- Freeze the percentage in the winning rule snapshot. The separate platform
-- margin capture continues to use payout_charge_facts.
CREATE OR REPLACE FUNCTION "payout_check_rule"(
  charge_row "payout_charges", part "payout_allocations"
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  candidate "payout_rules"%ROWTYPE;
  winner "payout_rules"%ROWTYPE;
  profile_version integer;
  account jsonb;
BEGIN
  IF part."kind" = 'RULE' THEN
    account := charge_row."rule_accounts" -> part."recipient_id"::text;
    IF charge_row."rule_snapshot" IS NULL
       OR part."rule_id" IS DISTINCT FROM charge_row."rule_id"
       OR part."rule_version" IS DISTINCT FROM (charge_row."rule_snapshot" ->> 'version')::integer
       OR part."profile_id" IS DISTINCT FROM charge_row."profile_id"
       OR part."profile_version" IS DISTINCT FROM (charge_row."rule_snapshot" ->> 'profileVersion')::integer
       OR account IS NULL
       OR part."rate" IS DISTINCT FROM (account ->> 'percentage')::numeric THEN
      RAISE EXCEPTION 'payout_charge_beneficiary_unbalanced' USING ERRCODE = '23514';
    END IF;
    IF part."basis_reason" <> 'ELIGIBLE' OR (account ->> 'reason') IS DISTINCT FROM 'ELIGIBLE'
       OR part."payment_account_ref" IS DISTINCT FROM (account ->> 'paymentAccountRef')
       OR (charge_row."profile_id" IS NOT NULL AND part."amount" = 0) THEN
      RAISE EXCEPTION 'payout_rule_account_incoherent' USING ERRCODE = '23514';
    END IF;
    RETURN charge_row."rule_snapshot";
  END IF;

  IF charge_row."rule_business_at" IS NULL OR NOT isfinite(charge_row."rule_business_at") THEN
    RAISE EXCEPTION 'invalid_payout_business_date' USING ERRCODE = '23514';
  END IF;
  -- Prisma exposes rule timestamps as JavaScript Dates, with millisecond precision.
  FOR candidate IN
    SELECT pr.* FROM "payout_rules" pr
    WHERE pr."tenant_id" = charge_row."tenant_id" AND pr."yard_id" = charge_row."yard_id"
      AND pr."status" = 'ACTIVE'
      AND date_trunc('milliseconds', pr."effective_from") <= charge_row."rule_business_at"
      AND (pr."effective_to" IS NULL OR charge_row."rule_business_at" < date_trunc('milliseconds', pr."effective_to"))
      AND pr."scope" = 'YARD'
    LIMIT 2 FOR SHARE OF pr
  LOOP
    IF winner."id" IS NULL THEN
      winner := candidate;
    ELSE
      RAISE EXCEPTION 'payout_rule_ambiguous' USING ERRCODE = '23514';
    END IF;
  END LOOP;

  IF charge_row."rule_id" IS DISTINCT FROM winner."id"
     OR charge_row."profile_id" IS DISTINCT FROM winner."profile_id"
     OR (winner."id" IS NOT NULL AND winner."version" <= 0) THEN
    RAISE EXCEPTION 'payout_rule_selection_incoherent' USING ERRCODE = '23514';
  END IF;
  IF winner."id" IS NULL THEN
    RETURN NULL;
  END IF;
  IF winner."profile_id" IS NOT NULL THEN
    SELECT "version" INTO profile_version FROM "yard_payout_profiles"
    WHERE "tenant_id" = charge_row."tenant_id" AND "yard_id" = charge_row."yard_id"
      AND "id" = winner."profile_id" AND "receipt_mode" = 'PLATFORM_ACCOUNT' AND "version" > 0
    FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'payout_rule_selection_incoherent' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN jsonb_build_object(
    'version', winner."version", 'recipientId', winner."recipient_id", 'percentage', winner."percentage",
    'yardPercentage', winner."yard_percentage", 'profileVersion', profile_version, 'status', winner."status", 'scope', winner."scope",
    'effectiveFrom', winner."effective_from", 'effectiveTo', winner."effective_to"
  );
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
  -- A baixa tira a retenÃ§Ã£o do saldo a pagar, sem perder o saldo histÃ³rico do retrato.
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
    expected_yard_total := ROUND(
      charge_row."distributable_base_amount" * COALESCE((charge_row."rule_snapshot" ->> 'yardPercentage')::numeric, 100) / 100, 2
    );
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

COMMIT;
