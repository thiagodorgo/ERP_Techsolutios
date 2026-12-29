BEGIN;

ALTER TABLE "payout_recipients" ALTER COLUMN "yard_id" DROP NOT NULL;
ALTER TABLE "payout_recipients" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'YARD';
ALTER TABLE "payout_recipients" ADD CONSTRAINT payout_recipients_kind_yard_check CHECK ((kind = 'YARD' AND yard_id IS NOT NULL) OR (kind IN ('ORGANIZATION', 'PLATFORM') AND yard_id IS NULL));
CREATE UNIQUE INDEX "payout_recipients_tenant_kind_key" ON "payout_recipients" ("tenant_id", "kind") WHERE "kind" IN ('ORGANIZATION','PLATFORM');

ALTER TABLE "payout_recipients"
  ADD CONSTRAINT "payout_recipients_tenant_id_kind_key" UNIQUE ("tenant_id", "id", "kind");

ALTER TABLE "impound_payment_intents"
  ADD CONSTRAINT "impound_payment_intents_tenant_id_process_key" UNIQUE ("tenant_id", "id", "process_id");

CREATE TYPE "PayoutAllocationStatus" AS ENUM ('CALCULATED', 'SENT', 'SETTLED', 'CANCELLED', 'REVERSED');

CREATE TABLE "tenant_payout_settings" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "tenant_id" UUID NOT NULL,
  "invoice_tax_rate" DECIMAL(9,6) NOT NULL, "municipal_tax_rate" DECIMAL(9,6) NOT NULL,
  "valid_from" TIMESTAMPTZ(6) NOT NULL, "valid_to" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "tenant_payout_settings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "tenant_payout_settings_rates_check" CHECK ("invoice_tax_rate" BETWEEN 0 AND 100 AND "municipal_tax_rate" BETWEEN 0 AND 100),
  CONSTRAINT "tenant_payout_settings_period_check" CHECK ("valid_to" IS NULL OR "valid_to" > "valid_from"),
  CONSTRAINT "tenant_payout_settings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT,
  CONSTRAINT "tenant_payout_settings_tenant_id_id_key" UNIQUE ("tenant_id", "id")
);
CREATE INDEX "tenant_payout_settings_tenant_valid_from_idx" ON "tenant_payout_settings" ("tenant_id", "valid_from");

CREATE TABLE "yard_payout_tax_settings" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "tenant_id" UUID NOT NULL, "yard_id" UUID NOT NULL,
  "municipal_tax_rate" DECIMAL(9,6) NOT NULL, "valid_from" TIMESTAMPTZ(6) NOT NULL, "valid_to" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "yard_payout_tax_settings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "yard_payout_tax_settings_rate_check" CHECK ("municipal_tax_rate" BETWEEN 0 AND 100),
  CONSTRAINT "yard_payout_tax_settings_period_check" CHECK ("valid_to" IS NULL OR "valid_to" > "valid_from"),
  CONSTRAINT "yard_payout_tax_settings_tenant_yard_fkey" FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "yard_payout_tax_settings_tenant_id_id_key" UNIQUE ("tenant_id", "id")
);
CREATE INDEX "yard_payout_tax_settings_tenant_yard_valid_from_idx" ON "yard_payout_tax_settings" ("tenant_id", "yard_id", "valid_from");

-- btree_gist is installed by 20260903000000_ass09_economic_groups_fx_rates.
-- The exclusions also reject concurrent writes to overlapping half-open periods.
ALTER TABLE "tenant_payout_settings"
  ADD CONSTRAINT "tenant_payout_settings_no_overlap"
  EXCLUDE USING gist ("tenant_id" WITH =, tstzrange("valid_from", "valid_to", '[)') WITH &&);
ALTER TABLE "yard_payout_tax_settings"
  ADD CONSTRAINT "yard_payout_tax_settings_no_overlap"
  EXCLUDE USING gist ("tenant_id" WITH =, "yard_id" WITH =, tstzrange("valid_from", "valid_to", '[)') WITH &&);

CREATE FUNCTION "payout_tax_settings_guard_period"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF TG_TABLE_NAME = 'tenant_payout_settings' THEN
      IF EXISTS (
        SELECT 1 FROM "tenant_payout_settings" s
        WHERE s."tenant_id" = NEW."tenant_id"
          AND tstzrange(s."valid_from", s."valid_to", '[)') && tstzrange(NEW."valid_from", NEW."valid_to", '[)')
      ) THEN
        RAISE EXCEPTION 'tenant_payout_settings_no_overlap' USING ERRCODE = '23P01';
      END IF;
    ELSE
      IF EXISTS (
        SELECT 1 FROM "yard_payout_tax_settings" s
        WHERE s."tenant_id" = NEW."tenant_id" AND s."yard_id" = NEW."yard_id"
          AND tstzrange(s."valid_from", s."valid_to", '[)') && tstzrange(NEW."valid_from", NEW."valid_to", '[)')
      ) THEN
        RAISE EXCEPTION 'yard_payout_tax_settings_no_overlap' USING ERRCODE = '23P01';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD."valid_to" IS NULL AND NEW."valid_to" IS NOT NULL
       AND (to_jsonb(NEW) - 'valid_to') = (to_jsonb(OLD) - 'valid_to') THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'payout_tax_setting_history_immutable' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER "tenant_payout_settings_guard_period"
  BEFORE INSERT OR UPDATE OR DELETE ON "tenant_payout_settings"
  FOR EACH ROW EXECUTE FUNCTION "payout_tax_settings_guard_period"();
CREATE TRIGGER "yard_payout_tax_settings_guard_period"
  BEFORE INSERT OR UPDATE OR DELETE ON "yard_payout_tax_settings"
  FOR EACH ROW EXECUTE FUNCTION "payout_tax_settings_guard_period"();

CREATE TABLE "payout_charges" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "tenant_id" UUID NOT NULL, "intent_id" UUID NOT NULL,
  "process_id" UUID NOT NULL, "yard_id" UUID NOT NULL, "profile_id" UUID,
  "rule_id" UUID,
  "rule_business_at" TIMESTAMPTZ(3) NOT NULL,
  "rule_snapshot" JSONB,
  "rule_accounts" JSONB NOT NULL DEFAULT '{}',
  "status" "PayoutAllocationStatus" NOT NULL DEFAULT 'CALCULATED',
  "service_due_amount" DECIMAL(12,2) NOT NULL, "platform_margin_amount" DECIMAL(12,2) NOT NULL,
  "gross_amount" DECIMAL(12,2) NOT NULL, "gateway_fee_amount" DECIMAL(12,2) NOT NULL,
  "tax_invoice_amount" DECIMAL(12,2) NOT NULL, "tax_municipal_amount" DECIMAL(12,2) NOT NULL,
  "distributable_base_amount" DECIMAL(12,2) NOT NULL, "yard_active" BOOLEAN NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payout_charges_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payout_charges_amounts_nonnegative" CHECK ("service_due_amount" >= 0 AND "platform_margin_amount" >= 0 AND "gross_amount" >= 0 AND "gateway_fee_amount" >= 0 AND "tax_invoice_amount" >= 0 AND "tax_municipal_amount" >= 0 AND "distributable_base_amount" >= 0),
  CONSTRAINT "payout_charges_gateway_fee_zero_check" CHECK ("gateway_fee_amount" = 0),
  CONSTRAINT "payout_charges_gross_check" CHECK ("gross_amount" = "service_due_amount" + "platform_margin_amount"),
  CONSTRAINT "payout_charges_base_check" CHECK ("distributable_base_amount" = "service_due_amount" - "gateway_fee_amount" - "tax_invoice_amount" - "tax_municipal_amount"),
  CONSTRAINT "payout_charges_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT,
  CONSTRAINT "payout_charges_tenant_yard_fkey" FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "payout_charges_tenant_profile_fkey" FOREIGN KEY ("tenant_id", "profile_id") REFERENCES "yard_payout_profiles"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "payout_charges_tenant_rule_fkey" FOREIGN KEY ("tenant_id", "rule_id") REFERENCES "payout_rules"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT payout_charges_intent_process_fkey FOREIGN KEY (tenant_id, intent_id, process_id) REFERENCES impound_payment_intents(tenant_id, id, process_id) ON DELETE RESTRICT,
  CONSTRAINT "payout_charges_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "payout_charges_tenant_charge_intent_process_key" UNIQUE ("tenant_id", "id", "intent_id", "process_id"),
  CONSTRAINT "payout_charges_tenant_intent_key" UNIQUE ("tenant_id", "intent_id")
);
CREATE INDEX "payout_charges_tenant_process_idx" ON "payout_charges" ("tenant_id", "process_id");

CREATE TABLE "payout_allocations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "tenant_id" UUID NOT NULL, "charge_id" UUID NOT NULL,
  "intent_id" UUID NOT NULL, "process_id" UUID NOT NULL,
  "kind" TEXT NOT NULL, "recipient_id" UUID NOT NULL,
  -- Derive the FK discriminator so the writer cannot choose a different account kind.
  "recipient_kind" TEXT GENERATED ALWAYS AS (
    CASE "kind" WHEN 'RULE' THEN 'YARD' WHEN 'RESIDUAL' THEN 'ORGANIZATION' ELSE 'PLATFORM' END
  ) STORED NOT NULL,
  "rule_id" UUID, "rule_version" INTEGER, "profile_id" UUID, "profile_version" INTEGER, "rate" DECIMAL(9,6), "payment_account_ref" TEXT,
  "basis_reason" TEXT NOT NULL DEFAULT '',
  "amount" DECIMAL(12,2) NOT NULL, "status" "PayoutAllocationStatus" NOT NULL DEFAULT 'CALCULATED',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payout_allocations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT payout_allocations_amount_nonnegative CHECK (amount >= 0),
  CONSTRAINT payout_allocations_kind_coherence_check CHECK (
    ("kind" = 'RULE' AND "rule_id" IS NOT NULL AND "rule_version" > 0
      AND "rule_version" IS NOT NULL AND "rate" IS NOT NULL AND "rate" BETWEEN 0 AND 100
      AND NULLIF("payment_account_ref", '') IS NOT NULL)
    OR ("kind" IN ('RESIDUAL', 'PLATFORM_MARGIN') AND "rule_id" IS NULL
      AND "rule_version" IS NULL AND "profile_id" IS NULL AND "rate" IS NULL)
  ),
  CONSTRAINT "payout_allocations_profile_coherence_check" CHECK (
    ("profile_id" IS NULL AND "profile_version" IS NULL)
    OR ("profile_id" IS NOT NULL AND "profile_version" IS NOT NULL AND "profile_version" > 0)
  ),
  CONSTRAINT "payout_allocations_tenant_charge_fkey" FOREIGN KEY ("tenant_id", "charge_id", "intent_id", "process_id") REFERENCES "payout_charges"("tenant_id", "id", "intent_id", "process_id") ON DELETE RESTRICT,
  CONSTRAINT "payout_allocations_tenant_recipient_fkey" FOREIGN KEY ("tenant_id", "recipient_id", "recipient_kind") REFERENCES "payout_recipients"("tenant_id", "id", "kind") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "payout_allocations_tenant_rule_fkey" FOREIGN KEY ("tenant_id", "rule_id") REFERENCES "payout_rules"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "payout_allocations_tenant_profile_fkey" FOREIGN KEY ("tenant_id", "profile_id") REFERENCES "yard_payout_profiles"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "payout_allocations_tenant_id_id_key" UNIQUE ("tenant_id", "id")
);
CREATE INDEX "payout_allocations_tenant_charge_idx" ON "payout_allocations" ("tenant_id", "charge_id");

CREATE UNIQUE INDEX "payout_allocations_tenant_charge_residual_key"
  ON "payout_allocations" ("tenant_id", "charge_id") WHERE "kind" = 'RESIDUAL';
CREATE UNIQUE INDEX "payout_allocations_tenant_charge_margin_key"
  ON "payout_allocations" ("tenant_id", "charge_id") WHERE "kind" = 'PLATFORM_MARGIN';
CREATE UNIQUE INDEX "payout_allocations_tenant_charge_rule_recipient_key"
  ON "payout_allocations" ("tenant_id", "charge_id", "recipient_id") WHERE "kind" = 'RULE';

CREATE TABLE "payout_holds" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "tenant_id" UUID NOT NULL, "charge_id" UUID NOT NULL,
  "intent_id" UUID NOT NULL, "process_id" UUID NOT NULL, "due_recipient_id" UUID, "reason" TEXT NOT NULL,
  "basis_reason" TEXT NOT NULL DEFAULT '',
  "status" TEXT NOT NULL DEFAULT 'DUE', "amount" DECIMAL(12,2) NOT NULL, "remaining_amount" DECIMAL(12,2) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payout_holds_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payout_holds_amount_check" CHECK ("amount" > 0 AND "remaining_amount" >= 0 AND "remaining_amount" <= "amount"),
  CONSTRAINT "payout_holds_reason_check" CHECK ("reason" IN ('NO_RULE','PENDING_ACCOUNT','YARD_INACTIVE')),
  CONSTRAINT "payout_holds_status_check" CHECK ("status" IN ('DUE','RELEASED','CANCELLED')),
  CONSTRAINT "payout_holds_tenant_charge_fkey" FOREIGN KEY ("tenant_id", "charge_id", "intent_id", "process_id") REFERENCES "payout_charges"("tenant_id", "id", "intent_id", "process_id") ON DELETE RESTRICT,
  CONSTRAINT "payout_holds_tenant_recipient_fkey" FOREIGN KEY ("tenant_id", "due_recipient_id") REFERENCES "payout_recipients"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "payout_holds_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "payout_holds_tenant_charge_due_recipient_key" UNIQUE ("tenant_id", "charge_id", "due_recipient_id")
);
CREATE UNIQUE INDEX "payout_holds_tenant_charge_undesignated_key"
  ON "payout_holds" ("tenant_id", "charge_id") WHERE "due_recipient_id" IS NULL;
CREATE INDEX "payout_holds_tenant_charge_idx" ON "payout_holds" ("tenant_id", "charge_id");

-- Freeze the values used to calculate the split. This block supports dispatch
-- from CALCULATED to SENT. Later lifecycle events require their own ledger.
CREATE FUNCTION "payout_preserve_ledger_history"() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME IN ('payout_charges', 'payout_allocations') THEN
    -- Generated columns are recomputed after BEFORE triggers.
    IF (to_jsonb(NEW) - ARRAY['status', 'updated_at', 'recipient_kind']) =
       (to_jsonb(OLD) - ARRAY['status', 'updated_at', 'recipient_kind']) THEN
      IF NEW."status" IS NOT DISTINCT FROM OLD."status"
         OR (OLD."status" = 'CALCULATED' AND NEW."status" = 'SENT') THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'payout_ledger_status_transition_invalid' USING ERRCODE = '23514', DETAIL = TG_TABLE_NAME;
    END IF;
  END IF;
  RAISE EXCEPTION 'payout_ledger_history_immutable' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER "payout_charges_preserve_history"
  BEFORE INSERT OR UPDATE OR DELETE ON "payout_charges"
  FOR EACH ROW EXECUTE FUNCTION "payout_preserve_ledger_history"();
CREATE TRIGGER "payout_allocations_preserve_history"
  BEFORE INSERT OR UPDATE OR DELETE ON "payout_allocations"
  FOR EACH ROW EXECUTE FUNCTION "payout_preserve_ledger_history"();
CREATE TRIGGER "payout_holds_preserve_history"
  BEFORE INSERT OR UPDATE OR DELETE ON "payout_holds"
  FOR EACH ROW EXECUTE FUNCTION "payout_preserve_ledger_history"();

-- Select from the same organization, yard, item and business instant as the
-- server resolver. For a RULE part, use the captured winner and accounts:
-- archiving a rule or changing an account later cannot change a posted split.
CREATE FUNCTION "payout_check_rule"(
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
    'profileVersion', profile_version, 'status', winner."status", 'scope', winner."scope",
    'effectiveFrom', winner."effective_from", 'effectiveTo', winner."effective_to"
  );
END;
$$;

CREATE FUNCTION "payout_charge_facts"(target_tenant uuid, target_intent uuid)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  source_process uuid;
  source_yard uuid;
  source_intent "impound_payment_intents"%ROWTYPE;
  active_yard boolean;
  business_at timestamptz;
  invoice_rate numeric;
  tenant_municipal_rate numeric;
  yard_municipal_rate numeric;
  margin_rate numeric;
  candidate_margin_rate numeric;
BEGIN
  SELECT p."id", p."yard_id" INTO source_process, source_yard
  FROM "impound_payment_intents" i
  JOIN "impound_processes" p ON p."tenant_id" = i."tenant_id" AND p."id" = i."process_id"
  WHERE i."tenant_id" = target_tenant AND i."id" = target_intent
  FOR SHARE OF p;

  SELECT i.* INTO source_intent
  FROM "impound_payment_intents" i
  WHERE i."tenant_id" = target_tenant AND i."id" = target_intent AND i."process_id" = source_process
  FOR SHARE OF i;
  IF NOT FOUND OR source_intent."status" <> 'pending' OR source_intent."paid_amount" <> 0 THEN
    RAISE EXCEPTION 'payout_intent_not_reservable' USING ERRCODE = '23514';
  END IF;

  SELECT y."active" INTO active_yard FROM "yards" y
  WHERE y."tenant_id" = target_tenant AND y."id" = source_yard
  FOR SHARE OF y;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payout_charge_yard_missing' USING ERRCODE = '23514';
  END IF;

  business_at := date_trunc('milliseconds', source_intent."created_at");
  SELECT s."invoice_tax_rate", s."municipal_tax_rate" INTO invoice_rate, tenant_municipal_rate
  FROM "tenant_payout_settings" s
  WHERE s."tenant_id" = target_tenant
    AND date_trunc('milliseconds', s."valid_from") <= business_at
    AND (s."valid_to" IS NULL OR business_at < date_trunc('milliseconds', s."valid_to"))
  FOR SHARE OF s;

  SELECT s."municipal_tax_rate" INTO yard_municipal_rate
  FROM "yard_payout_tax_settings" s
  WHERE s."tenant_id" = target_tenant AND s."yard_id" = source_yard
    AND date_trunc('milliseconds', s."valid_from") <= business_at
    AND (s."valid_to" IS NULL OR business_at < date_trunc('milliseconds', s."valid_to"))
  FOR SHARE OF s;

  FOR candidate_margin_rate IN
    SELECT m."percentage" FROM "payout_platform_margin_rules" m
    WHERE m."tenant_id" = target_tenant AND m."status" = 'ACTIVE'
      AND m."contract_approved_at" IS NOT NULL
      AND date_trunc('milliseconds', m."effective_from") <= business_at
      AND (m."effective_to" IS NULL OR business_at < date_trunc('milliseconds', m."effective_to"))
    LIMIT 2 FOR SHARE OF m
  LOOP
    IF margin_rate IS NOT NULL THEN
      RAISE EXCEPTION 'platform_margin_ambiguous' USING ERRCODE = '23514';
    END IF;
    margin_rate := candidate_margin_rate;
  END LOOP;

  RETURN jsonb_build_object(
    'process_id', source_process,
    'yard_id', source_yard,
    'service_due_amount', source_intent."amount",
    'rule_business_at', business_at,
    'yard_active', active_yard,
    'tax_invoice_amount', ROUND(source_intent."amount" * COALESCE(invoice_rate, 0) / 100, 2),
    'tax_municipal_amount', ROUND(source_intent."amount" * COALESCE(yard_municipal_rate, tenant_municipal_rate, 0) / 100, 2),
    'platform_margin_amount', ROUND(source_intent."amount" * COALESCE(margin_rate, 0) / 100, 2)
  );
END;
$$;

-- Capture the accounts that the selected rule actually uses. Lock the source rows
-- through commit, and keep the capture immutable with the rest of the charge.
CREATE FUNCTION "payout_capture_rule_accounts"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  fact record;
  supplied jsonb := to_jsonb(NEW);
BEGIN
  FOR fact IN SELECT * FROM jsonb_each("payout_charge_facts"(NEW."tenant_id", NEW."intent_id"))
  LOOP
    IF (supplied -> fact.key) IS DISTINCT FROM fact.value THEN
      RAISE EXCEPTION 'payout_charge_fact_incoherent' USING ERRCODE = '23514', DETAIL = fact.key;
    END IF;
  END LOOP;
  NEW."rule_snapshot" := "payout_check_rule"(NEW, NULL::"payout_allocations");
  SELECT COALESCE(jsonb_object_agg(account."id", jsonb_build_object(
    'reason', CASE
      WHEN NOT NEW."yard_active" THEN 'YARD_INACTIVE'
      WHEN NULLIF(account."payment_account_ref", '') IS NULL THEN 'MISSING_ACCOUNT'
      WHEN account."status" <> 'ACTIVE' THEN 'ACCOUNT_INACTIVE'
      WHEN account."account_confirmed_at" IS NULL THEN 'ACCOUNT_UNCONFIRMED'
      ELSE 'ELIGIBLE'
    END,
    'status', account."status", 'confirmedAt', account."account_confirmed_at",
    'paymentAccountRef', account."payment_account_ref", 'percentage', account."percentage",
    'enteredProfileAt', account."entered_profile_at", 'entrySeq', account."entry_seq"
  )), '{}'::jsonb) INTO NEW."rule_accounts"
  FROM (
    SELECT r."id", r."status", r."payment_account_ref", r."account_confirmed_at",
           COALESCE(s."percentage", pr."percentage") AS "percentage",
           s."entered_profile_at", s."entry_seq"
    FROM "payout_rules" pr
    LEFT JOIN "yard_payout_profile_shares" s
      ON s."tenant_id" = pr."tenant_id" AND s."profile_id" = pr."profile_id"
    JOIN "payout_recipients" r
      ON r."tenant_id" = pr."tenant_id" AND r."yard_id" = pr."yard_id"
     AND r."id" = COALESCE(s."recipient_id", pr."recipient_id") AND r."kind" = 'YARD'
    WHERE pr."tenant_id" = NEW."tenant_id" AND pr."yard_id" = NEW."yard_id"
      AND pr."id" = NEW."rule_id"
    ORDER BY r."id"
    FOR SHARE OF r
  ) account;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "payout_charges_capture_rule_accounts"
  BEFORE INSERT ON "payout_charges"
  FOR EACH ROW EXECUTE FUNCTION "payout_capture_rule_accounts"();

CREATE FUNCTION "payout_capture_part_basis"() RETURNS trigger LANGUAGE plpgsql AS $$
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
CREATE TRIGGER "payout_allocations_capture_basis"
  BEFORE INSERT ON "payout_allocations"
  FOR EACH ROW EXECUTE FUNCTION "payout_capture_part_basis"();
CREATE TRIGGER "payout_holds_capture_basis"
  BEFORE INSERT ON "payout_holds"
  FOR EACH ROW EXECUTE FUNCTION "payout_capture_part_basis"();

CREATE FUNCTION "payout_charge_assert_balance"() RETURNS trigger LANGUAGE plpgsql AS $$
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
    WHERE "tenant_id" = NEW."tenant_id" AND "charge_id" = target_charge AND "status" = 'DUE';

  IF EXISTS (
    SELECT 1 FROM "payout_holds" h
    WHERE h."tenant_id" = NEW."tenant_id" AND h."charge_id" = target_charge AND h."status" = 'DUE'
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
    WHERE h."tenant_id" = NEW."tenant_id" AND h."charge_id" = target_charge AND h."status" = 'DUE'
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
       WHERE h."tenant_id" = NEW."tenant_id" AND h."charge_id" = target_charge AND h."status" = 'DUE'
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
    WHERE h."tenant_id" = NEW."tenant_id" AND h."charge_id" = target_charge AND h."status" = 'DUE'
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
      WHERE "tenant_id" = NEW."tenant_id" AND "charge_id" = target_charge AND "status" = 'DUE'
    )
    SELECT 1 FROM expected FULL JOIN posted USING ("recipient_id")
    WHERE COALESCE(posted.cents, 0) <> COALESCE(expected.cents, 0)
  ) THEN
    RAISE EXCEPTION 'payout_charge_beneficiary_unbalanced' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER "payout_charge_balance_deferred"
  AFTER INSERT OR UPDATE ON "payout_charges"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "payout_charge_assert_balance"();
CREATE CONSTRAINT TRIGGER "payout_allocation_balance_deferred"
  AFTER INSERT OR UPDATE ON "payout_allocations"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "payout_charge_assert_balance"();
CREATE CONSTRAINT TRIGGER "payout_hold_balance_deferred"
  AFTER INSERT ON "payout_holds"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "payout_charge_assert_balance"();

ALTER TABLE "tenant_payout_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenant_payout_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_payout_settings_tenant_isolation" ON "tenant_payout_settings" USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER TABLE "yard_payout_tax_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "yard_payout_tax_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY "yard_payout_tax_settings_tenant_isolation" ON "yard_payout_tax_settings" USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER TABLE "payout_charges" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payout_charges" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payout_charges_tenant_isolation" ON "payout_charges" USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER TABLE "payout_allocations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payout_allocations" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payout_allocations_tenant_isolation" ON "payout_allocations" USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER TABLE "payout_holds" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payout_holds" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payout_holds_tenant_isolation" ON "payout_holds" USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;

-- ROLLBACK (manual): only before the ledger is in use and while all recipients are YARD.
-- BEGIN;
-- DROP TRIGGER "payout_charges_capture_rule_accounts" ON "payout_charges";
-- DROP TRIGGER "payout_charge_balance_deferred" ON "payout_charges";
-- DROP TRIGGER "payout_allocation_balance_deferred" ON "payout_allocations";
-- DROP TRIGGER "payout_hold_balance_deferred" ON "payout_holds";
-- DROP FUNCTION "payout_charge_assert_balance"();
-- DROP FUNCTION "payout_capture_rule_accounts"();
-- DROP FUNCTION "payout_charge_facts"(uuid, uuid);
-- DROP FUNCTION "payout_check_rule"("payout_charges", "payout_allocations");
-- DROP TABLE "payout_holds", "payout_allocations", "payout_charges", "yard_payout_tax_settings", "tenant_payout_settings";
-- DROP FUNCTION "payout_capture_part_basis"();
-- DROP FUNCTION "payout_preserve_ledger_history"();
-- DROP FUNCTION "payout_tax_settings_guard_period"();
-- DROP TYPE "PayoutAllocationStatus";
-- ALTER TABLE "impound_payment_intents" DROP CONSTRAINT "impound_payment_intents_tenant_id_process_key";
-- DROP INDEX "payout_recipients_tenant_kind_key";
-- ALTER TABLE "payout_recipients" DROP CONSTRAINT "payout_recipients_tenant_id_kind_key",
--   DROP CONSTRAINT "payout_recipients_kind_yard_check", ALTER COLUMN "yard_id" SET NOT NULL,
--   DROP COLUMN "kind";
-- COMMIT;
