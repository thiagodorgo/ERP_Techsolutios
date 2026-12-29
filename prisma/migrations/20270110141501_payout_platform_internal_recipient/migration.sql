BEGIN;

ALTER TABLE "payout_recipients"
  DROP CONSTRAINT "payout_recipients_active_account_check",
  ADD CONSTRAINT "payout_recipients_active_account_check" CHECK (
    ("kind" = 'PLATFORM' AND "payment_account_ref" IS NULL AND "account_confirmed_at" IS NULL)
    OR ("kind" <> 'PLATFORM' AND (
      "status" <> 'ACTIVE' OR ("payment_account_ref" IS NOT NULL AND "account_confirmed_at" IS NOT NULL)
    ))
  );

CREATE OR REPLACE FUNCTION "payout_capture_part_basis"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  charge_row "payout_charges"%ROWTYPE;
  direct_recipient_id uuid;
  destination record;
BEGIN
  SELECT * INTO charge_row FROM "payout_charges"
    WHERE "tenant_id" = NEW."tenant_id" AND "id" = NEW."charge_id";
  -- An allocation can arrive after charge capture. Check the intent again
  -- under lock when there is a parent charge for this transaction to use.
  IF FOUND AND TG_TABLE_NAME = 'payout_allocations' THEN
    PERFORM 1 FROM "impound_payment_intents" i
    WHERE i."tenant_id" = charge_row."tenant_id" AND i."id" = charge_row."intent_id"
      AND i."process_id" = charge_row."process_id" AND i."status" = 'pending' AND i."paid_amount" = 0
    FOR SHARE OF i;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'payout_intent_not_reservable' USING ERRCODE = '23514';
    END IF;

    IF NEW."kind" IN ('RESIDUAL', 'PLATFORM_MARGIN') THEN
      -- The composite FK handles missing recipients and mismatched kinds.
      SELECT r."status", r."payment_account_ref", r."account_confirmed_at" INTO destination
      FROM "payout_recipients" r
      WHERE r."tenant_id" = NEW."tenant_id" AND r."id" = NEW."recipient_id"
        AND r."kind" = CASE NEW."kind" WHEN 'RESIDUAL' THEN 'ORGANIZATION' ELSE 'PLATFORM' END
      FOR SHARE OF r;

      IF FOUND THEN
        IF NEW."kind" = 'RESIDUAL' AND (
          destination."status" <> 'ACTIVE' OR destination."account_confirmed_at" IS NULL
          OR NULLIF(btrim(destination."payment_account_ref"), '') IS NULL
          OR NEW."payment_account_ref" IS DISTINCT FROM destination."payment_account_ref"
        ) THEN
          RAISE EXCEPTION 'payout_residual_destination_ineligible' USING ERRCODE = '23514';
        END IF;
        IF NEW."kind" = 'PLATFORM_MARGIN' AND (
          destination."status" <> 'ACTIVE' OR destination."payment_account_ref" IS NOT NULL
          OR destination."account_confirmed_at" IS NOT NULL OR NEW."payment_account_ref" IS NOT NULL
        ) THEN
          RAISE EXCEPTION 'payout_platform_destination_ineligible' USING ERRCODE = '23514';
        END IF;
      END IF;
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'payout_holds' THEN
    NEW."basis_reason" := COALESCE(charge_row."rule_accounts" -> NEW."due_recipient_id"::text ->> 'reason', NEW."reason");
  ELSIF NEW."kind" = 'RULE' THEN
    NEW."basis_reason" := COALESCE(charge_row."rule_accounts" -> NEW."recipient_id"::text ->> 'reason', 'NO_RULE');
  ELSIF NEW."kind" = 'RESIDUAL' THEN
    IF charge_row."profile_id" IS NOT NULL THEN
      NEW."basis_reason" := 'PROFILE';
    ELSE
      direct_recipient_id := (charge_row."rule_snapshot" ->> 'recipientId')::uuid;
      NEW."basis_reason" := COALESCE(charge_row."rule_accounts" -> direct_recipient_id::text ->> 'reason',
        CASE WHEN NOT charge_row."yard_active" THEN 'YARD_INACTIVE' ELSE 'NO_RULE' END);
    END IF;
  ELSE
    NEW."basis_reason" := 'PLATFORM_MARGIN';
  END IF;
  RETURN NEW;
END;
$$;

COMMIT;

-- ROLLBACK (requires no ACTIVE PLATFORM recipients with null account fields).
-- BEGIN;
--
-- ALTER TABLE "payout_recipients"
--   DROP CONSTRAINT "payout_recipients_active_account_check",
--   ADD CONSTRAINT "payout_recipients_active_account_check" CHECK (
--     "status" <> 'ACTIVE'
--     OR ("payment_account_ref" IS NOT NULL AND "account_confirmed_at" IS NOT NULL)
--   );
--
-- CREATE OR REPLACE FUNCTION "payout_capture_part_basis"() RETURNS trigger LANGUAGE plpgsql AS $$
-- DECLARE
--   charge_row "payout_charges"%ROWTYPE;
--   direct_recipient_id uuid;
-- BEGIN
--   SELECT * INTO charge_row FROM "payout_charges"
--     WHERE "tenant_id" = NEW."tenant_id" AND "id" = NEW."charge_id";
--   -- An allocation can arrive after charge capture. Check the intent again
--   -- under lock when there is a parent charge for this transaction to use.
--   IF FOUND AND TG_TABLE_NAME = 'payout_allocations' THEN
--     PERFORM 1 FROM "impound_payment_intents" i
--     WHERE i."tenant_id" = charge_row."tenant_id" AND i."id" = charge_row."intent_id"
--       AND i."process_id" = charge_row."process_id" AND i."status" = 'pending' AND i."paid_amount" = 0
--     FOR SHARE OF i;
--     IF NOT FOUND THEN
--       RAISE EXCEPTION 'payout_intent_not_reservable' USING ERRCODE = '23514';
--     END IF;
--   END IF;
--   IF TG_TABLE_NAME = 'payout_holds' THEN
--     NEW."basis_reason" := COALESCE(charge_row."rule_accounts" -> NEW."due_recipient_id"::text ->> 'reason', NEW."reason");
--   ELSIF NEW."kind" = 'RULE' THEN
--     NEW."basis_reason" := COALESCE(charge_row."rule_accounts" -> NEW."recipient_id"::text ->> 'reason', 'NO_RULE');
--   ELSIF NEW."kind" = 'RESIDUAL' THEN
--     IF charge_row."profile_id" IS NOT NULL THEN
--       NEW."basis_reason" := 'PROFILE';
--     ELSE
--       direct_recipient_id := (charge_row."rule_snapshot" ->> 'recipientId')::uuid;
--       NEW."basis_reason" := COALESCE(charge_row."rule_accounts" -> direct_recipient_id::text ->> 'reason',
--         CASE WHEN NOT charge_row."yard_active" THEN 'YARD_INACTIVE' ELSE 'NO_RULE' END);
--     END IF;
--   ELSE
--     NEW."basis_reason" := 'PLATFORM_MARGIN';
--   END IF;
--   RETURN NEW;
-- END;
-- $$;
--
-- COMMIT;
