-- B-LEG-M03-06 · fatos do provedor, dinheiro observado/efetivado e vigência dos atos on-line.
BEGIN;

ALTER TABLE impound_payment_intents
  DROP CONSTRAINT impound_payment_intents_held_reason_chk,
  ADD CONSTRAINT impound_payment_intents_held_reason_chk CHECK (held_reason IS NULL OR held_reason IN ('amount_short', 'overpayment', 'duplicate_payment', 'paid_after_cancel', 'paid_after_expire', 'paid_after_manual_settlement', 'paid_after_reversal', 'reversal_remainder', 'refund_requested', 'refund_unclassified', 'chargeback_disputed', 'yard_account_unavailable', 'period_closed', 'settlement_blocked'));

ALTER TABLE financial_entries
  ADD CONSTRAINT financial_entries_tenant_account_id_key UNIQUE (tenant_id, account_id, id);

CREATE TABLE impound_payment_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  intent_id UUID NOT NULL,
  provider TEXT NOT NULL,
  external_charge_id TEXT NOT NULL,
  provider_payment_intent_id TEXT NOT NULL,
  gross_cents BIGINT NOT NULL,
  service_cents BIGINT NOT NULL,
  provider_paid_at TIMESTAMPTZ(6) NOT NULL,
  origin_account_id UUID,
  refunded_observed_cents BIGINT NOT NULL DEFAULT 0,
  refunded_cents BIGINT NOT NULL DEFAULT 0,
  dispute_id TEXT,
  disputed_at TIMESTAMPTZ(6),
  dispute_result TEXT,
  pending_code TEXT,
  applied_service_cents BIGINT NOT NULL DEFAULT 0,
  held_service_cents BIGINT NOT NULL DEFAULT 0,
  refunded_service_cents BIGINT NOT NULL DEFAULT 0,
  held_reason TEXT,
  is_duplicate BOOLEAN NOT NULL DEFAULT false,
  next_act_n INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT impound_payment_receipts_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT impound_payment_receipts_account_key UNIQUE (tenant_id, id, origin_account_id),
  CONSTRAINT impound_payment_receipts_act_scope_key UNIQUE (tenant_id, id, intent_id, origin_account_id),
  CONSTRAINT impound_payment_receipts_dispute_key UNIQUE (tenant_id, id, dispute_id),
  CONSTRAINT impound_payment_receipts_intent_fkey FOREIGN KEY (tenant_id, intent_id)
    REFERENCES impound_payment_intents (tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT impound_payment_receipts_origin_fkey FOREIGN KEY (tenant_id, origin_account_id)
    REFERENCES financial_accounts (tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT impound_payment_receipts_gross_chk CHECK (gross_cents BETWEEN 1 AND 9007199254740991),
  CONSTRAINT impound_payment_receipts_service_chk CHECK (service_cents BETWEEN 1 AND gross_cents),
  CONSTRAINT impound_payment_receipts_refunds_chk CHECK (0 <= refunded_cents AND refunded_cents <= refunded_observed_cents AND refunded_observed_cents <= gross_cents),
  CONSTRAINT impound_payment_receipts_balances_chk CHECK (
    applied_service_cents BETWEEN 0 AND service_cents AND held_service_cents BETWEEN 0 AND service_cents
      AND refunded_service_cents BETWEEN 0 AND service_cents
      AND service_cents = applied_service_cents + held_service_cents + refunded_service_cents
  ),
  CONSTRAINT impound_payment_receipts_held_pair_chk CHECK ((held_service_cents > 0) = (held_reason IS NOT NULL)),
  CONSTRAINT impound_payment_receipts_held_reason_chk CHECK (held_reason IS NULL OR held_reason IN ('amount_short', 'overpayment', 'duplicate_payment', 'paid_after_cancel', 'paid_after_expire', 'paid_after_manual_settlement', 'paid_after_reversal', 'reversal_remainder', 'refund_requested', 'refund_unclassified', 'chargeback_disputed', 'yard_account_unavailable', 'period_closed', 'settlement_blocked')),
  CONSTRAINT impound_payment_receipts_dispute_chk CHECK (
    (dispute_id IS NULL) = (disputed_at IS NULL)
      AND (dispute_result IS NULL OR (dispute_id IS NOT NULL AND dispute_result IN ('won', 'lost')))
  ),
  CONSTRAINT impound_payment_receipts_act_n_chk CHECK (next_act_n >= 1)
);
CREATE UNIQUE INDEX impound_payment_receipts_charge_key ON impound_payment_receipts (provider, external_charge_id);
CREATE INDEX impound_payment_receipts_intent_idx ON impound_payment_receipts (tenant_id, intent_id);

CREATE TABLE impound_payment_money_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  receipt_id UUID NOT NULL,
  kind TEXT NOT NULL,
  provider_fact_key TEXT NOT NULL,
  provider_movement_id TEXT,
  gross_cents BIGINT NOT NULL,
  service_cents BIGINT,
  occurred_at TIMESTAMPTZ(6) NOT NULL,
  posting_date DATE,
  account_id UUID,
  entry_id UUID,
  effective_at TIMESTAMPTZ(6),
  dispute_debit_event_id UUID,
  CONSTRAINT impound_payment_money_events_receipt_id_key UNIQUE (tenant_id, receipt_id, id),
  CONSTRAINT impound_payment_money_events_account_key UNIQUE (tenant_id, receipt_id, account_id, id),
  CONSTRAINT impound_payment_money_events_fact_key UNIQUE (tenant_id, receipt_id, kind, provider_fact_key),
  CONSTRAINT impound_payment_money_events_receipt_fkey FOREIGN KEY (tenant_id, receipt_id)
    REFERENCES impound_payment_receipts (tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT impound_payment_money_events_receipt_account_fkey FOREIGN KEY (tenant_id, receipt_id, account_id)
    REFERENCES impound_payment_receipts (tenant_id, id, origin_account_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT impound_payment_money_events_entry_fkey FOREIGN KEY (tenant_id, account_id, entry_id)
    REFERENCES financial_entries (tenant_id, account_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT impound_payment_money_events_debit_fkey FOREIGN KEY (tenant_id, receipt_id, dispute_debit_event_id)
    REFERENCES impound_payment_money_events (tenant_id, receipt_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT impound_payment_money_events_kind_chk CHECK (kind IN ('capture', 'refund', 'dispute_debit', 'dispute_credit')),
  CONSTRAINT impound_payment_money_events_gross_chk CHECK (gross_cents BETWEEN 1 AND 9007199254740991),
  CONSTRAINT impound_payment_money_events_service_chk CHECK (service_cents IS NULL OR service_cents BETWEEN 0 AND gross_cents),
  CONSTRAINT impound_payment_money_events_effective_chk CHECK (
    (effective_at IS NULL AND service_cents IS NULL AND entry_id IS NULL)
      OR (effective_at IS NOT NULL AND account_id IS NOT NULL AND service_cents IS NOT NULL
        AND ((service_cents > 0) = (entry_id IS NOT NULL)))
  ),
  CONSTRAINT impound_payment_money_events_posting_chk CHECK (
    (entry_id IS NOT NULL AND posting_date IS NOT NULL) OR (entry_id IS NULL AND posting_date IS NULL)
  ),
  CONSTRAINT impound_payment_money_events_debit_chk CHECK (
    (dispute_debit_event_id IS NULL OR (kind = 'dispute_credit' AND dispute_debit_event_id <> id))
      AND (kind <> 'dispute_credit' OR effective_at IS NULL OR dispute_debit_event_id IS NOT NULL)
  )
);
CREATE UNIQUE INDEX impound_payment_money_events_movement_key
  ON impound_payment_money_events (tenant_id, receipt_id, provider_movement_id) WHERE provider_movement_id IS NOT NULL;
CREATE UNIQUE INDEX impound_payment_money_events_entry_key
  ON impound_payment_money_events (tenant_id, entry_id) WHERE entry_id IS NOT NULL;
CREATE INDEX impound_payment_money_events_receipt_occurred_idx
  ON impound_payment_money_events (tenant_id, receipt_id, occurred_at, id);

CREATE TABLE impound_payment_money_links (
  tenant_id UUID NOT NULL,
  receipt_id UUID NOT NULL,
  account_id UUID NOT NULL,
  out_event_id UUID NOT NULL,
  ingress_event_id UUID NOT NULL,
  service_cents BIGINT NOT NULL,
  CONSTRAINT impound_payment_money_links_pkey PRIMARY KEY (tenant_id, out_event_id, ingress_event_id),
  CONSTRAINT impound_payment_money_links_out_fkey FOREIGN KEY (tenant_id, receipt_id, account_id, out_event_id)
    REFERENCES impound_payment_money_events (tenant_id, receipt_id, account_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT impound_payment_money_links_ingress_fkey FOREIGN KEY (tenant_id, receipt_id, account_id, ingress_event_id)
    REFERENCES impound_payment_money_events (tenant_id, receipt_id, account_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT impound_payment_money_links_cents_chk CHECK (service_cents BETWEEN 1 AND 9007199254740991),
  CONSTRAINT impound_payment_money_links_distinct_chk CHECK (out_event_id <> ingress_event_id)
);
CREATE INDEX impound_payment_money_links_ingress_idx ON impound_payment_money_links (tenant_id, ingress_event_id);

ALTER TABLE impound_manual_settlements
  ADD COLUMN origin TEXT NOT NULL DEFAULT 'counter',
  ADD COLUMN payment_intent_id UUID,
  ADD COLUMN receipt_id UUID,
  ADD COLUMN act_n INTEGER,
  ADD COLUMN posting_date DATE,
  ADD CONSTRAINT impound_manual_settlements_online_chk CHECK (
    (origin = 'counter' AND payment_intent_id IS NULL AND receipt_id IS NULL AND act_n IS NULL AND posting_date IS NULL)
      OR (origin = 'online' AND payment_intent_id IS NOT NULL AND receipt_id IS NOT NULL
        AND act_n IS NOT NULL AND act_n >= 1 AND posting_date IS NOT NULL)
  ),
  ADD CONSTRAINT impound_manual_settlements_payment_intent_fkey FOREIGN KEY (tenant_id, payment_intent_id)
    REFERENCES impound_payment_intents (tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  ADD CONSTRAINT impound_manual_settlements_online_receipt_fkey FOREIGN KEY (tenant_id, receipt_id, payment_intent_id, account_id)
    REFERENCES impound_payment_receipts (tenant_id, id, intent_id, origin_account_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  ADD CONSTRAINT impound_manual_settlements_receipt_id_key UNIQUE (tenant_id, receipt_id, id),
  ADD CONSTRAINT impound_manual_settlements_online_act_key UNIQUE (tenant_id, receipt_id, act_n);
DROP INDEX impound_manual_settlements_entry_key;
CREATE UNIQUE INDEX impound_manual_settlements_entry_key
  ON impound_manual_settlements (tenant_id, entry_id) WHERE origin = 'counter';

CREATE TABLE impound_online_settlement_allocations (
  tenant_id UUID NOT NULL,
  receipt_id UUID NOT NULL,
  settlement_id UUID NOT NULL,
  money_event_id UUID NOT NULL,
  service_cents BIGINT NOT NULL,
  CONSTRAINT impound_online_settlement_allocations_pkey PRIMARY KEY (tenant_id, settlement_id, money_event_id),
  CONSTRAINT impound_online_settlement_allocations_act_fkey FOREIGN KEY (tenant_id, receipt_id, settlement_id)
    REFERENCES impound_manual_settlements (tenant_id, receipt_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT impound_online_settlement_allocations_event_fkey FOREIGN KEY (tenant_id, receipt_id, money_event_id)
    REFERENCES impound_payment_money_events (tenant_id, receipt_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT impound_online_settlement_allocations_cents_chk CHECK (service_cents BETWEEN 1 AND 9007199254740991)
);
CREATE INDEX impound_online_settlement_allocations_event_idx ON impound_online_settlement_allocations (tenant_id, money_event_id);

CREATE TABLE impound_online_settlement_unlinks (
  tenant_id UUID NOT NULL,
  receipt_id UUID NOT NULL,
  settlement_id UUID NOT NULL,
  trigger_money_event_id UUID,
  dispute_id TEXT,
  occurred_at TIMESTAMPTZ(6) NOT NULL,
  posting_date DATE NOT NULL,
  reason TEXT NOT NULL,
  CONSTRAINT impound_online_settlement_unlinks_pkey PRIMARY KEY (tenant_id, settlement_id),
  CONSTRAINT impound_online_settlement_unlinks_act_fkey FOREIGN KEY (tenant_id, receipt_id, settlement_id)
    REFERENCES impound_manual_settlements (tenant_id, receipt_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT impound_online_settlement_unlinks_event_fkey FOREIGN KEY (tenant_id, receipt_id, trigger_money_event_id)
    REFERENCES impound_payment_money_events (tenant_id, receipt_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT impound_online_settlement_unlinks_dispute_fkey FOREIGN KEY (tenant_id, receipt_id, dispute_id)
    REFERENCES impound_payment_receipts (tenant_id, id, dispute_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT impound_online_settlement_unlinks_trigger_chk CHECK (
    (reason = 'refund' AND trigger_money_event_id IS NOT NULL AND dispute_id IS NULL)
      OR (reason = 'dispute' AND dispute_id IS NOT NULL AND trigger_money_event_id IS NULL)
  )
);

CREATE FUNCTION impound_online_settlement_unlinks_check_refund() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.reason = 'refund' AND EXISTS (
    SELECT 1 FROM impound_payment_money_events e
    WHERE e.tenant_id = NEW.tenant_id AND e.receipt_id = NEW.receipt_id
      AND e.id = NEW.trigger_money_event_id AND e.kind <> 'refund'
  ) THEN
    RAISE EXCEPTION 'refund unlink requires a refund event'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'impound_online_settlement_unlinks_trigger_chk';
  END IF;
  RETURN NEW;
END;
$fn$;
CREATE TRIGGER impound_online_settlement_unlinks_check_refund BEFORE INSERT ON impound_online_settlement_unlinks
  FOR EACH ROW EXECUTE FUNCTION impound_online_settlement_unlinks_check_refund();

CREATE FUNCTION impound_payment_receipts_preserve_history() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF ROW(NEW.id, NEW.tenant_id, NEW.intent_id, NEW.provider, NEW.external_charge_id,
    NEW.provider_payment_intent_id, NEW.provider_paid_at, NEW.is_duplicate, NEW.created_at)
      IS DISTINCT FROM ROW(OLD.id, OLD.tenant_id, OLD.intent_id, OLD.provider, OLD.external_charge_id,
    OLD.provider_payment_intent_id, OLD.provider_paid_at, OLD.is_duplicate, OLD.created_at)
    OR (OLD.origin_account_id IS NOT NULL AND NEW.origin_account_id IS DISTINCT FROM OLD.origin_account_id)
    OR NEW.gross_cents < OLD.gross_cents OR NEW.refunded_observed_cents < OLD.refunded_observed_cents
    OR NEW.refunded_cents < OLD.refunded_cents OR NEW.next_act_n < OLD.next_act_n THEN
    RAISE EXCEPTION 'payment receipt identity and recorded history are immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$fn$;
CREATE TRIGGER impound_payment_receipts_preserve_history BEFORE UPDATE ON impound_payment_receipts
  FOR EACH ROW EXECUTE FUNCTION impound_payment_receipts_preserve_history();

CREATE FUNCTION impound_payment_money_events_preserve_history() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF ROW(NEW.id, NEW.tenant_id, NEW.receipt_id, NEW.kind, NEW.provider_fact_key, NEW.gross_cents, NEW.occurred_at)
      IS DISTINCT FROM ROW(OLD.id, OLD.tenant_id, OLD.receipt_id, OLD.kind, OLD.provider_fact_key, OLD.gross_cents, OLD.occurred_at)
    OR (OLD.provider_movement_id IS NOT NULL AND NEW.provider_movement_id IS DISTINCT FROM OLD.provider_movement_id)
    OR (OLD.effective_at IS NOT NULL AND
      ROW(NEW.account_id, NEW.entry_id, NEW.service_cents, NEW.effective_at, NEW.posting_date, NEW.dispute_debit_event_id)
        IS DISTINCT FROM
      ROW(OLD.account_id, OLD.entry_id, OLD.service_cents, OLD.effective_at, OLD.posting_date, OLD.dispute_debit_event_id)) THEN
    RAISE EXCEPTION 'money event identity and effective posting are immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$fn$;
CREATE TRIGGER impound_payment_money_events_preserve_history BEFORE UPDATE ON impound_payment_money_events
  FOR EACH ROW EXECUTE FUNCTION impound_payment_money_events_preserve_history();

ALTER TABLE impound_payment_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE impound_payment_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY impound_payment_receipts_tenant_isolation ON impound_payment_receipts
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
CREATE TRIGGER impound_payment_receipts_block_mutation BEFORE DELETE ON impound_payment_receipts
  FOR EACH ROW EXECUTE FUNCTION impound_manual_settlements_block_mutation();

ALTER TABLE impound_payment_money_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE impound_payment_money_events FORCE ROW LEVEL SECURITY;
CREATE POLICY impound_payment_money_events_tenant_isolation ON impound_payment_money_events
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
CREATE TRIGGER impound_payment_money_events_block_mutation BEFORE DELETE ON impound_payment_money_events
  FOR EACH ROW EXECUTE FUNCTION impound_manual_settlements_block_mutation();

ALTER TABLE impound_payment_money_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE impound_payment_money_links FORCE ROW LEVEL SECURITY;
CREATE POLICY impound_payment_money_links_tenant_isolation ON impound_payment_money_links
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
CREATE TRIGGER impound_payment_money_links_block_mutation BEFORE UPDATE OR DELETE ON impound_payment_money_links
  FOR EACH ROW EXECUTE FUNCTION impound_manual_settlements_block_mutation();

ALTER TABLE impound_online_settlement_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE impound_online_settlement_allocations FORCE ROW LEVEL SECURITY;
CREATE POLICY impound_online_settlement_allocations_tenant_isolation ON impound_online_settlement_allocations
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
CREATE TRIGGER impound_online_settlement_allocations_block_mutation BEFORE UPDATE OR DELETE ON impound_online_settlement_allocations
  FOR EACH ROW EXECUTE FUNCTION impound_manual_settlements_block_mutation();

ALTER TABLE impound_online_settlement_unlinks ENABLE ROW LEVEL SECURITY;
ALTER TABLE impound_online_settlement_unlinks FORCE ROW LEVEL SECURITY;
CREATE POLICY impound_online_settlement_unlinks_tenant_isolation ON impound_online_settlement_unlinks
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
CREATE TRIGGER impound_online_settlement_unlinks_block_mutation BEFORE UPDATE OR DELETE ON impound_online_settlement_unlinks
  FOR EACH ROW EXECUTE FUNCTION impound_manual_settlements_block_mutation();

-- A mesma trava de linha preserva o balcão e também libera a cobrança após a desconstituição on-line.
CREATE OR REPLACE FUNCTION impound_settlement_line_single_active() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM 1 FROM process_charges WHERE tenant_id = NEW.tenant_id AND id = NEW.charge_id FOR UPDATE;
  IF EXISTS (
    SELECT 1 FROM impound_manual_settlement_lines l
    WHERE l.tenant_id = NEW.tenant_id AND l.charge_id = NEW.charge_id
      AND NOT EXISTS (
        SELECT 1 FROM impound_settlement_reversals r
        WHERE r.tenant_id = l.tenant_id AND r.settlement_id = l.settlement_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM impound_online_settlement_unlinks u
        WHERE u.tenant_id = l.tenant_id AND u.settlement_id = l.settlement_id
      )
  ) THEN
    RAISE EXCEPTION 'charge already has an active settlement' USING ERRCODE = 'unique_violation', CONSTRAINT = 'impound_settlement_line_single_active';
  END IF;
  RETURN NEW;
END;
$fn$;

COMMIT;

-- Volta em uma transação própria. O SQL abaixo só se aplica antes de existir histórico on-line.
-- Se houver fatos, preserve o conjunto (recibos, eventos, vínculos, atos e linhas, títulos, lançamentos
-- e identificadores) em arquivo verificado, com conciliação e autorização, e corrija para a frente.
-- A chave antiga não representa dois atos ligados ao mesmo ingresso. Nunca descarte atos para recriá-la.
-- ROLLBACK SQL
-- SET LOCAL row_security = off;
-- DO $guard$
-- BEGIN
--   IF EXISTS (SELECT 1 FROM impound_payment_receipts) THEN
--     RAISE EXCEPTION 'online settlement history must be preserved before rollback';
--   END IF;
-- END;
-- $guard$;
-- CREATE OR REPLACE FUNCTION impound_settlement_line_single_active() RETURNS trigger LANGUAGE plpgsql AS $fn$
-- BEGIN
--   PERFORM 1 FROM "process_charges" WHERE "tenant_id" = NEW."tenant_id" AND "id" = NEW."charge_id" FOR UPDATE;
--   IF EXISTS (
--     SELECT 1 FROM "impound_manual_settlement_lines" l
--     WHERE l."tenant_id" = NEW."tenant_id" AND l."charge_id" = NEW."charge_id"
--       AND NOT EXISTS (
--         SELECT 1 FROM "impound_settlement_reversals" r
--         WHERE r."tenant_id" = l."tenant_id" AND r."settlement_id" = l."settlement_id"
--       )
--   ) THEN
--     RAISE EXCEPTION 'charge already has an active settlement' USING ERRCODE='unique_violation', CONSTRAINT='impound_settlement_line_single_active';
--   END IF;
--   RETURN NEW;
-- END;
-- $fn$;
-- DROP TABLE impound_online_settlement_unlinks;
-- DROP TABLE impound_online_settlement_allocations;
-- DROP TABLE impound_payment_money_links;
-- DROP INDEX impound_manual_settlements_entry_key;
-- ALTER TABLE impound_manual_settlements
--   DROP COLUMN posting_date, DROP COLUMN act_n, DROP COLUMN receipt_id,
--   DROP COLUMN payment_intent_id, DROP COLUMN origin;
-- CREATE UNIQUE INDEX impound_manual_settlements_entry_key ON impound_manual_settlements (tenant_id, entry_id);
-- DROP TABLE impound_payment_money_events;
-- DROP TABLE impound_payment_receipts;
-- DROP FUNCTION impound_online_settlement_unlinks_check_refund();
-- DROP FUNCTION impound_payment_receipts_preserve_history();
-- DROP FUNCTION impound_payment_money_events_preserve_history();
-- ALTER TABLE financial_entries DROP CONSTRAINT financial_entries_tenant_account_id_key;
-- ALTER TABLE impound_payment_intents
--   DROP CONSTRAINT impound_payment_intents_held_reason_chk,
--   ADD CONSTRAINT impound_payment_intents_held_reason_chk CHECK (held_reason IS NULL OR held_reason IN ('amount_short', 'overpayment', 'duplicate_payment', 'paid_after_cancel', 'paid_after_expire', 'paid_after_manual_settlement', 'paid_after_reversal', 'reversal_remainder', 'refund_requested', 'refund_unclassified', 'chargeback_disputed'));
