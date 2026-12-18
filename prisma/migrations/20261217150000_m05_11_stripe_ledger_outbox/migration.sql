-- B-LEG-M05-11 F2 — Stripe em conta única, tarifa global versionada e ledger tenant-scoped.
-- Rollback manual: somente antes de qualquer cobrança, remover na ordem decisions, reconciliations,
-- outbox, parts, ledgers e tariffs; restaurar o CHECK anterior sem Stripe. Nunca apagar dinheiro gravado.
BEGIN;

ALTER TABLE "billing_provider_configs" DROP CONSTRAINT "billing_provider_configs_provider_check";
ALTER TABLE "billing_provider_configs" ADD CONSTRAINT "billing_provider_configs_provider_check"
  CHECK ("provider" IN ('asaas', 'iugu', 'mercadopago', 'stripe', 'focusnfe', 'nfeio', 'plugnotas'));

CREATE TABLE "billing_provider_tariffs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "provider" TEXT NOT NULL,
  "currency" TEXT NOT NULL,
  "payment_method" TEXT NOT NULL,
  "card_region" TEXT NOT NULL,
  "installment_count" INTEGER NOT NULL,
  "fixed_fee_cents" INTEGER NOT NULL,
  "percentage_rate_micros" BIGINT NOT NULL,
  "calculation_rule" TEXT NOT NULL,
  "effective_from" TIMESTAMPTZ(6) NOT NULL,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "billing_provider_tariffs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "billing_provider_tariffs_provider_check" CHECK ("provider" = 'stripe'),
  CONSTRAINT "billing_provider_tariffs_currency_check" CHECK ("currency" = 'BRL'),
  CONSTRAINT "billing_provider_tariffs_payment_method_check" CHECK ("payment_method" IN ('pix', 'boleto', 'credit_card')),
  CONSTRAINT "billing_provider_tariffs_dimensions_check" CHECK (
    ("payment_method" IN ('pix', 'boleto') AND "card_region" = 'not_applicable' AND "installment_count" = 0)
    OR ("payment_method" = 'credit_card' AND "card_region" IN ('domestic', 'international') AND "installment_count" BETWEEN 1 AND 12)
  ),
  CONSTRAINT "billing_provider_tariffs_fixed_fee_check" CHECK ("fixed_fee_cents" >= 0),
  CONSTRAINT "billing_provider_tariffs_percentage_rate_check" CHECK ("percentage_rate_micros" >= 0 AND "percentage_rate_micros" < 100000000),
  CONSTRAINT "billing_provider_tariffs_calculation_rule_check" CHECK ("calculation_rule" = 'gross_up_minimum_net_v1'),
  CONSTRAINT "billing_provider_tariffs_provider_fkey" FOREIGN KEY ("provider") REFERENCES "billing_provider_configs"("provider") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "billing_provider_tariffs_dimension_effective_key" ON "billing_provider_tariffs"("provider", "currency", "payment_method", "card_region", "installment_count", "effective_from");
CREATE INDEX "billing_provider_tariffs_lookup_idx" ON "billing_provider_tariffs"("provider", "currency", "payment_method", "card_region", "installment_count", "effective_from" DESC);

CREATE TABLE "impound_payment_ledgers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "yard_id" UUID NOT NULL,
  "intent_id" UUID NOT NULL,
  "operation" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "external_reference" TEXT NOT NULL,
  "provider_charge_id" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "currency" TEXT NOT NULL DEFAULT 'BRL',
  "service_due_cents" INTEGER NOT NULL,
  "platform_margin_rate_micros" BIGINT NOT NULL,
  "platform_margin_cents" INTEGER NOT NULL,
  "provider_fee_cents" INTEGER NOT NULL,
  "amount_cents" INTEGER NOT NULL,
  "tariff_id" UUID NOT NULL,
  "tariff_effective_from" TIMESTAMPTZ(6) NOT NULL,
  "tariff_payment_method" TEXT NOT NULL,
  "tariff_card_region" TEXT NOT NULL,
  "tariff_installment_count" INTEGER NOT NULL,
  "tariff_fixed_fee_cents" INTEGER NOT NULL,
  "tariff_percentage_rate_micros" BIGINT NOT NULL,
  "tariff_calculation_rule" TEXT NOT NULL,
  "charge_business_at" TIMESTAMPTZ(6) NOT NULL,
  "request_fingerprint" CHAR(64) NOT NULL,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "impound_payment_ledgers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "impound_payment_ledgers_operation_present_check" CHECK (btrim("operation") <> ''),
  CONSTRAINT "impound_payment_ledgers_provider_check" CHECK ("provider" = 'stripe'),
  CONSTRAINT "impound_payment_ledgers_status_check" CHECK ("status" IN ('PENDING', 'CHARGED', 'PENDING_RECONCILIATION', 'SETTLED', 'FAILED')),
  CONSTRAINT "impound_payment_ledgers_currency_check" CHECK ("currency" = 'BRL'),
  CONSTRAINT "impound_payment_ledgers_money_check" CHECK (
    "service_due_cents" > 0 AND "platform_margin_cents" >= 0 AND "provider_fee_cents" >= 0
    AND "amount_cents" = "service_due_cents" + "platform_margin_cents" + "provider_fee_cents"
  ),
  CONSTRAINT "impound_payment_ledgers_margin_rate_check" CHECK ("platform_margin_rate_micros" >= 0 AND "platform_margin_rate_micros" <= 100000000),
  CONSTRAINT "impound_payment_ledgers_tariff_rate_check" CHECK ("tariff_percentage_rate_micros" BETWEEN 0 AND 99999999),
  CONSTRAINT "impound_payment_ledgers_fingerprint_check" CHECK ("request_fingerprint" ~ '^[a-f0-9]{64}$')
);
CREATE UNIQUE INDEX "impound_payment_ledgers_tenant_id_id_key" ON "impound_payment_ledgers"("tenant_id", "id");
CREATE UNIQUE INDEX "impound_payment_ledgers_operation_key" ON "impound_payment_ledgers"("tenant_id", "yard_id", "intent_id", "operation");
CREATE INDEX "impound_payment_ledgers_tenant_id_yard_id_status_idx" ON "impound_payment_ledgers"("tenant_id", "yard_id", "status");
ALTER TABLE "impound_payment_ledgers" ADD CONSTRAINT "impound_payment_ledgers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_payment_ledgers" ADD CONSTRAINT "impound_payment_ledgers_tenant_id_yard_id_fkey" FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_payment_ledgers" ADD CONSTRAINT "impound_payment_ledgers_tenant_id_intent_id_fkey" FOREIGN KEY ("tenant_id", "intent_id") REFERENCES "impound_payment_intents"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_payment_ledgers" ADD CONSTRAINT "impound_payment_ledgers_tariff_id_fkey" FOREIGN KEY ("tariff_id") REFERENCES "billing_provider_tariffs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "impound_payment_ledger_parts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "ledger_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "amount_cents" INTEGER NOT NULL,
  "recipient_ref" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "impound_payment_ledger_parts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "impound_payment_ledger_parts_kind_check" CHECK ("kind" IN ('YARD', 'MANAGER', 'PLATFORM_MARGIN')),
  CONSTRAINT "impound_payment_ledger_parts_amount_check" CHECK ("amount_cents" > 0),
  CONSTRAINT "impound_payment_ledger_parts_recipient_check" CHECK (btrim("recipient_ref") <> '')
);
CREATE UNIQUE INDEX "impound_payment_ledger_parts_tenant_id_id_key" ON "impound_payment_ledger_parts"("tenant_id", "id");
CREATE UNIQUE INDEX "impound_payment_ledger_parts_tenant_id_ledger_id_kind_key" ON "impound_payment_ledger_parts"("tenant_id", "ledger_id", "kind");
CREATE INDEX "impound_payment_ledger_parts_tenant_id_ledger_id_idx" ON "impound_payment_ledger_parts"("tenant_id", "ledger_id");
ALTER TABLE "impound_payment_ledger_parts" ADD CONSTRAINT "impound_payment_ledger_parts_tenant_id_ledger_id_fkey" FOREIGN KEY ("tenant_id", "ledger_id") REFERENCES "impound_payment_ledgers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "patio_charge_outbox" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "ledger_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "reference" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "lease_until" TIMESTAMPTZ(6),
  "last_error_code" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "patio_charge_outbox_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "patio_charge_outbox_kind_check" CHECK ("kind" = 'patio_charge_create'),
  CONSTRAINT "patio_charge_outbox_status_check" CHECK ("status" IN ('PENDING', 'LEASED', 'DONE', 'FAILED')),
  CONSTRAINT "patio_charge_outbox_attempts_check" CHECK ("attempts" BETWEEN 0 AND 8),
  CONSTRAINT "patio_charge_outbox_reference_check" CHECK (btrim("reference") <> '')
);
CREATE UNIQUE INDEX "patio_charge_outbox_tenant_id_id_key" ON "patio_charge_outbox"("tenant_id", "id");
CREATE UNIQUE INDEX "patio_charge_outbox_tenant_id_ledger_id_kind_key" ON "patio_charge_outbox"("tenant_id", "ledger_id", "kind");
CREATE INDEX "patio_charge_outbox_tenant_id_status_next_attempt_at_idx" ON "patio_charge_outbox"("tenant_id", "status", "next_attempt_at");
ALTER TABLE "patio_charge_outbox" ADD CONSTRAINT "patio_charge_outbox_tenant_id_ledger_id_fkey" FOREIGN KEY ("tenant_id", "ledger_id") REFERENCES "impound_payment_ledgers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "billing_provider_reconciliations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "ledger_id" UUID NOT NULL,
  "provider" TEXT NOT NULL,
  "tenant_id" UUID NOT NULL,
  "yard_id" UUID NOT NULL,
  "intent_id" UUID NOT NULL,
  "expected_provider_fee_cents" INTEGER NOT NULL,
  "actual_provider_fee_cents" INTEGER,
  "difference_cents" INTEGER,
  "reason" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "opened_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "closed_at" TIMESTAMPTZ(6),
  "decided_by" UUID,
  "decision_note" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "billing_provider_reconciliations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "billing_provider_reconciliations_provider_check" CHECK ("provider" = 'stripe'),
  CONSTRAINT "billing_provider_reconciliations_money_check" CHECK ("expected_provider_fee_cents" >= 0),
  CONSTRAINT "billing_provider_reconciliations_reason_check" CHECK ("reason" IN ('provider_fee_missing', 'provider_fee_mismatch')),
  CONSTRAINT "billing_provider_reconciliations_status_check" CHECK ("status" IN ('OPEN', 'CLOSED')),
  CONSTRAINT "billing_provider_reconciliations_close_shape_check" CHECK (
    ("status" = 'OPEN' AND "closed_at" IS NULL AND "decided_by" IS NULL AND "decision_note" IS NULL)
    OR ("status" = 'CLOSED' AND "closed_at" IS NOT NULL AND "decided_by" IS NOT NULL AND "decision_note" IS NOT NULL AND btrim("decision_note") <> '')
  ),
  CONSTRAINT "billing_provider_reconciliations_ledger_id_fkey" FOREIGN KEY ("ledger_id") REFERENCES "impound_payment_ledgers"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "billing_provider_reconciliations_ledger_id_key" ON "billing_provider_reconciliations"("ledger_id");
CREATE INDEX "billing_provider_reconciliations_status_opened_at_idx" ON "billing_provider_reconciliations"("status", "opened_at");
CREATE INDEX "billing_provider_reconciliations_tenant_yard_intent_idx" ON "billing_provider_reconciliations"("tenant_id", "yard_id", "intent_id");

CREATE TABLE "billing_provider_reconciliation_decisions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "reconciliation_id" UUID NOT NULL,
  "actor_id" UUID NOT NULL,
  "note" TEXT NOT NULL,
  "decided_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "billing_provider_reconciliation_decisions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "billing_provider_reconciliation_decisions_note_check" CHECK (btrim("note") <> ''),
  CONSTRAINT "billing_provider_reconciliation_decisions_reconciliation_fkey" FOREIGN KEY ("reconciliation_id") REFERENCES "billing_provider_reconciliations"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "billing_provider_reconciliation_decisions_reconciliation_id_key" ON "billing_provider_reconciliation_decisions"("reconciliation_id");

CREATE OR REPLACE FUNCTION billing_provider_tariffs_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'billing_provider_tariffs is append-only: % is forbidden', TG_OP USING ERRCODE = 'restrict_violation';
END;
$$;
CREATE TRIGGER "billing_provider_tariffs_block_mutation" BEFORE UPDATE OR DELETE ON "billing_provider_tariffs" FOR EACH ROW EXECUTE FUNCTION billing_provider_tariffs_block_mutation();

CREATE OR REPLACE FUNCTION impound_payment_ledger_snapshot_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ledger snapshot is append-only: % is forbidden', TG_OP USING ERRCODE = 'restrict_violation';
END;
$$;
CREATE TRIGGER "impound_payment_ledger_parts_block_mutation" BEFORE UPDATE OR DELETE ON "impound_payment_ledger_parts" FOR EACH ROW EXECUTE FUNCTION impound_payment_ledger_snapshot_block_mutation();

CREATE OR REPLACE FUNCTION billing_provider_reconciliation_decisions_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'reconciliation decisions are append-only: % is forbidden', TG_OP USING ERRCODE = 'restrict_violation';
END;
$$;
CREATE TRIGGER "billing_provider_reconciliation_decisions_block_mutation" BEFORE UPDATE OR DELETE ON "billing_provider_reconciliation_decisions" FOR EACH ROW EXECUTE FUNCTION billing_provider_reconciliation_decisions_block_mutation();

ALTER TABLE "impound_payment_ledgers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "impound_payment_ledgers" FORCE ROW LEVEL SECURITY;
CREATE POLICY "impound_payment_ledgers_tenant_isolation" ON "impound_payment_ledgers" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER TABLE "impound_payment_ledger_parts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "impound_payment_ledger_parts" FORCE ROW LEVEL SECURITY;
CREATE POLICY "impound_payment_ledger_parts_tenant_isolation" ON "impound_payment_ledger_parts" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER TABLE "patio_charge_outbox" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "patio_charge_outbox" FORCE ROW LEVEL SECURITY;
CREATE POLICY "patio_charge_outbox_tenant_isolation" ON "patio_charge_outbox" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER TABLE "billing_provider_reconciliations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "billing_provider_reconciliations" FORCE ROW LEVEL SECURITY;
CREATE POLICY "billing_provider_reconciliations_tenant_isolation" ON "billing_provider_reconciliations" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
