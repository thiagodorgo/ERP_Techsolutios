BEGIN;

-- Before the dispatch migration, no release is credited by this ledger.
CREATE FUNCTION payout_hold_delivered_amount(hold_tenant uuid, hold_id uuid) RETURNS numeric
LANGUAGE sql STABLE AS $$ SELECT 0::numeric $$;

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
  hold_refunds_total numeric;
  hold_delivered_total numeric;
  margin_total numeric;
  residual_count bigint;
  direct_account_eligible boolean := false;
  rule_count bigint;
  hold_count bigint;
  expected_yard_total numeric;
BEGIN
  IF TG_TABLE_NAME = 'payout_charges' THEN
    target_charge := NEW."id";
  ELSIF TG_TABLE_NAME = 'payout_hold_refund_parts' THEN
    SELECT charge_id INTO STRICT target_charge FROM payout_holds
      WHERE tenant_id = NEW.tenant_id AND id = NEW.hold_id;
  ELSE
    target_charge := NEW."charge_id";
  END IF;

  SELECT * INTO STRICT charge_row FROM "payout_charges"
    WHERE "tenant_id" = NEW."tenant_id" AND "id" = target_charge
    FOR NO KEY UPDATE;

  IF EXISTS (
    SELECT 1 FROM payout_allocations a WHERE a.tenant_id = NEW.tenant_id AND a.charge_id = target_charge
      AND (a.status = 'CANCELLED') <> (charge_row.status = 'CANCELLED')
  ) THEN
    RAISE EXCEPTION 'payout_reissue_reservation_incomplete' USING ERRCODE = '23514';
  END IF;

  -- Cada parte estornada tem de pertencer à cobrança do hold. O saldo histórico
  -- de uma reserva cancelada continua compondo o bruto da cobrança cancelada.
  IF EXISTS (
    SELECT 1 FROM payout_holds h
    WHERE h.tenant_id = NEW.tenant_id AND h.charge_id = target_charge
      AND (
        (charge_row.status = 'CANCELLED' AND h.status <> 'CANCELLED')
        OR (charge_row.status <> 'CANCELLED' AND h.status = 'CANCELLED' AND h.remaining_amount <> 0)
      )
  ) THEN
    RAISE EXCEPTION 'payout_reissue_reservation_incomplete' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM payout_holds h
    LEFT JOIN payout_hold_refund_parts p ON p.tenant_id = h.tenant_id AND p.hold_id = h.id
    LEFT JOIN payout_refunds r ON r.tenant_id = p.tenant_id AND r.id = p.refund_id
    WHERE h.tenant_id = NEW.tenant_id AND h.charge_id = target_charge
    GROUP BY h.tenant_id, h.id, h.amount, h.remaining_amount, h.status
    HAVING h.remaining_amount + COALESCE(SUM(p.amount), 0) +
      payout_hold_delivered_amount(h.tenant_id, h.id) <> h.amount
      OR (h.status = 'RELEASED') <> (payout_hold_delivered_amount(h.tenant_id, h.id) > 0)
      OR BOOL_OR(r.charge_id <> target_charge)
  ) THEN
    RAISE EXCEPTION 'payout_charge_unbalanced' USING ERRCODE = '23514';
  END IF;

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
  SELECT COALESCE(SUM("remaining_amount"), 0), COUNT(*),
      COALESCE(SUM(payout_hold_delivered_amount("tenant_id", "id")), 0)
    INTO holds_total, hold_count, hold_delivered_total
    FROM "payout_holds"
    WHERE "tenant_id" = NEW."tenant_id" AND "charge_id" = target_charge;
  SELECT COALESCE(SUM(p.amount), 0) INTO hold_refunds_total
    FROM payout_hold_refund_parts p
    JOIN payout_holds h ON h.tenant_id = p.tenant_id AND h.id = p.hold_id
    WHERE h.tenant_id = NEW.tenant_id AND h.charge_id = target_charge;

  IF EXISTS (
    SELECT 1 FROM "payout_holds" h
    WHERE h."tenant_id" = NEW."tenant_id" AND h."charge_id" = target_charge
      AND ((charge_row."rule_id" IS NULL AND h."due_recipient_id" IS NOT NULL)
        OR (charge_row."rule_id" IS NOT NULL AND h."due_recipient_id" IS NULL))
  ) THEN
    RAISE EXCEPTION 'payout_charge_beneficiary_unbalanced' USING ERRCODE = '23514';
  END IF;

  IF residual_count <> 1 OR margin_total <> charge_row."platform_margin_amount"
     OR holds_total + hold_refunds_total + hold_delivered_total > charge_row."distributable_base_amount"
     OR allocations_total + holds_total + hold_refunds_total + hold_delivered_total + charge_row."gateway_fee_amount" <> charge_row."gross_amount" THEN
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
    WHERE h."tenant_id" = NEW."tenant_id" AND h."charge_id" = target_charge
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

  yard_total := yard_total + holds_total + hold_refunds_total + hold_delivered_total;
  IF yard_total <> expected_yard_total
     OR manager_total <> charge_row."service_due_amount" - charge_row."gateway_fee_amount" - expected_yard_total THEN
    RAISE EXCEPTION 'payout_charge_base_unbalanced' USING ERRCODE = '23514';
  END IF;

  IF (charge_row."profile_id" IS NULL AND (rule_count > 1 OR hold_count > 1))
     OR EXISTS (
       SELECT 1
       FROM "payout_holds" h
       WHERE h."tenant_id" = NEW."tenant_id" AND h."charge_id" = target_charge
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
    WHERE h."tenant_id" = NEW."tenant_id" AND h."charge_id" = target_charge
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
      SELECT "due_recipient_id", "amount" * 100
      FROM "payout_holds"
      WHERE "tenant_id" = NEW."tenant_id" AND "charge_id" = target_charge
    )
    SELECT 1 FROM expected FULL JOIN posted USING ("recipient_id")
    WHERE COALESCE(posted.cents, 0) <> COALESCE(expected.cents, 0)
  ) THEN
    RAISE EXCEPTION 'payout_charge_beneficiary_unbalanced' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER payout_hold_refund_balance_trigger
  AFTER INSERT ON payout_hold_refund_parts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payout_charge_assert_balance();

COMMIT;
