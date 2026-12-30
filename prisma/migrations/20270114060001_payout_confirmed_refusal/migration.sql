BEGIN;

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
    HAVING h.remaining_amount + COALESCE(SUM(p.amount) FILTER (WHERE r.status <> 'FAILED'), 0) +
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
    JOIN payout_holds h ON h.tenant_id = p.tenant_id AND h.id = p.hold_id AND EXISTS (SELECT 1 FROM payout_refunds active_refund
      WHERE active_refund.tenant_id = p.tenant_id AND active_refund.id = p.refund_id
        AND active_refund.status <> 'FAILED')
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

CREATE OR REPLACE FUNCTION payout_hold_draw_cap() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  drawn numeric;
  held numeric;
BEGIN
  SELECT amount INTO STRICT held FROM payout_holds
    WHERE tenant_id = NEW.tenant_id AND id = NEW.hold_id FOR UPDATE;

  SELECT COALESCE(SUM(h.amount), 0) + COALESCE(
    (SELECT SUM(r.released_amount) FROM payout_hold_releases r
      WHERE r.tenant_id = NEW.tenant_id AND r.hold_id = NEW.hold_id AND r.cancelled_at IS NULL), 0
  ) INTO drawn
  FROM payout_hold_refund_parts h
  WHERE h.tenant_id = NEW.tenant_id AND h.hold_id = NEW.hold_id AND EXISTS (SELECT 1 FROM payout_refunds active_refund
      WHERE active_refund.tenant_id = h.tenant_id AND active_refund.id = h.refund_id
        AND active_refund.status <> 'FAILED');

  IF drawn > held THEN
    RAISE EXCEPTION 'payout_hold_draw_exceeds_hold' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION payout_refund_part_cap() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  refunded numeric;
  settled numeric;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM payout_allocations a
    JOIN payout_refunds r ON r.tenant_id = a.tenant_id AND r.charge_id = a.charge_id
    WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.allocation_id AND r.id = NEW.refund_id
  ) THEN
    RAISE EXCEPTION 'payout_refund_part_charge_mismatch' USING ERRCODE = '23514';
  END IF;
  PERFORM id FROM payout_allocations WHERE tenant_id = NEW.tenant_id AND id = NEW.allocation_id FOR UPDATE;
  SELECT COALESCE(SUM(p.amount), 0) INTO refunded FROM payout_refund_parts p
    WHERE p.tenant_id = NEW.tenant_id AND p.allocation_id = NEW.allocation_id AND EXISTS (SELECT 1 FROM payout_refunds active_refund
      WHERE active_refund.tenant_id = p.tenant_id AND active_refund.id = p.refund_id
        AND active_refund.status <> 'FAILED');
  SELECT COALESCE(SUM(s.credited_amount), 0) INTO settled FROM payout_settlements s
    WHERE s.tenant_id = NEW.tenant_id AND s.allocation_id = NEW.allocation_id;
  IF refunded > settled THEN
    RAISE EXCEPTION 'payout_refund_part_exceeds_settled' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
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

  -- G2: ramo CANCELLED do reissue da reserva (igual a 20270110141507). Canceler charge/allocation
  -- (e hold cujo ÚNICO campo mudado é o status) continua passando pela guarda de dinheiro
  -- payout_assert_reissue_cancellable; repreender este ramo quebrava releasePayoutReservation.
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

  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'payout_holds' THEN
    -- Só o gatilho de encerramento recompõe a diferença integral do livro.
    IF pg_trigger_depth() = 2 AND OLD.status IN ('DUE','CANCELLED') AND NEW.status = 'DUE'
       AND NEW.remaining_amount > OLD.remaining_amount AND NEW.remaining_amount <= OLD.amount
       AND (to_jsonb(NEW) - ARRAY['remaining_amount','status','updated_at']) =
           (to_jsonb(OLD) - ARRAY['remaining_amount','status','updated_at'])
       AND NEW.remaining_amount = OLD.amount - COALESCE((
         SELECT SUM(p.amount) FROM payout_hold_refund_parts p
         JOIN payout_refunds r ON r.tenant_id = p.tenant_id AND r.id = p.refund_id
         WHERE p.tenant_id = OLD.tenant_id AND p.hold_id = OLD.id AND r.status <> 'FAILED'
       ), 0) AND payout_hold_delivered_amount(OLD.tenant_id, OLD.id) = 0 THEN
      RETURN NEW;
    END IF;

    IF NEW."tenant_id" = OLD."tenant_id" AND NEW."id" = OLD."id"
       AND NEW."charge_id" = OLD."charge_id" AND NEW."intent_id" = OLD."intent_id"
       AND NEW."process_id" = OLD."process_id"
       AND NEW."amount" = OLD."amount"
       AND NEW."due_recipient_id" IS NOT DISTINCT FROM OLD."due_recipient_id"
       AND NEW."reason" IS NOT DISTINCT FROM OLD."reason"
       AND NEW."basis_reason" IS NOT DISTINCT FROM OLD."basis_reason"
       AND NEW."provider_split_ref" IS NOT DISTINCT FROM OLD."provider_split_ref"
       AND NEW."remaining_amount" <= OLD."remaining_amount" AND NEW."remaining_amount" >= 0
       AND ((OLD."status" = 'DUE' AND NEW."status" IN ('DUE','RELEASED','CANCELLED'))
         OR (OLD."status" = 'RELEASED' AND NEW."status" = 'RELEASED')
         OR (OLD."status" = 'CANCELLED' AND NEW."status" = 'CANCELLED'))
    THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'payout_hold_lifecycle_invalid' USING ERRCODE = '23514';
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


-- Uma única escrita de erro não substitui a observação anterior já persistida.
CREATE FUNCTION payout_check_refusal_dispatch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'PENDING' OR OLD.claim_token IS NULL OR OLD.lease_until IS NULL
     OR OLD.operation_fingerprint IS DISTINCT FROM 'refund_refused_once'
     OR NEW.operation_fingerprint IS DISTINCT FROM OLD.operation_fingerprint
     OR NEW.last_error IS DISTINCT FROM 'recipient_recovery_refused'
     OR NEW.claim_token IS NOT NULL OR NEW.attempts < 2 THEN
    RAISE EXCEPTION 'payout_refusal_requires_recheck' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payout_check_refusal_dispatch_trigger BEFORE UPDATE OF status ON payout_outbox_events
  FOR EACH ROW WHEN (NEW.event_type = 'refund' AND NEW.status = 'FAILED' AND OLD.status <> 'FAILED')
  EXECUTE FUNCTION payout_check_refusal_dispatch();

CREATE FUNCTION payout_restore_refused_refund() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  part record;
BEGIN
  IF OLD.status = 'FAILED' THEN
    RAISE EXCEPTION 'payout_refusal_terminal' USING ERRCODE = '23514';
  END IF;
  IF NEW.status <> 'FAILED' THEN RETURN NEW; END IF;
  IF OLD.status NOT IN ('PENDING','PROCESSING') OR NOT EXISTS (
    SELECT 1 FROM payout_outbox_events e
    WHERE e.tenant_id = NEW.tenant_id AND e.aggregate_id = NEW.id AND e.event_type = 'refund' AND e.aggregate_type = 'refund'
      AND e.status = 'FAILED' AND e.last_error = 'recipient_recovery_refused'
      AND e.operation_fingerprint = 'refund_refused_once' AND e.claim_token IS NULL
  ) THEN
    RAISE EXCEPTION 'payout_refusal_unconfirmed' USING ERRCODE = '23514';
  END IF;
  FOR part IN SELECT hold_id, SUM(amount) AS amount FROM payout_hold_refund_parts
    WHERE tenant_id = NEW.tenant_id AND refund_id = NEW.id GROUP BY hold_id ORDER BY hold_id
  LOOP
    UPDATE payout_holds SET remaining_amount = remaining_amount + part.amount, status = 'DUE'
      WHERE tenant_id = NEW.tenant_id AND charge_id = NEW.charge_id AND id = part.hold_id
        AND status IN ('DUE','CANCELLED');
    IF NOT FOUND THEN RAISE EXCEPTION 'payout_refusal_hold_changed' USING ERRCODE = '23514'; END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payout_restore_refused_refund_trigger AFTER UPDATE OF status ON payout_refunds
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION payout_restore_refused_refund();

COMMIT;
