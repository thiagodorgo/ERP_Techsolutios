-- Prestação externa: dinheiro recebido e crédito parcial, sem alterar o valor da cobrança.
-- Rollback: exportar recibos e créditos antes de remover as estruturas desta migração.
BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE process_charges ADD COLUMN paid_amount NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE process_charges ADD CONSTRAINT process_charges_paid_amount_bounds
  CHECK (paid_amount >= 0 AND paid_amount <= 9999999999.99);
CREATE TABLE auction_accounting_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL, process_id UUID NOT NULL,
  sale_id UUID NOT NULL, client_action_id UUID NOT NULL, statement_reference TEXT NOT NULL,
  recorded_by UUID NOT NULL, recorded_at TIMESTAMPTZ(6) NOT NULL,
  received_cents BIGINT NOT NULL, debt_before_cents BIGINT NOT NULL, remaining_debt_cents BIGINT NOT NULL,
  account_id UUID NOT NULL, title_id UUID NOT NULL, entry_id UUID NOT NULL, snapshot JSONB NOT NULL,
  CONSTRAINT auction_accounting_tenant_id_key UNIQUE (tenant_id,id),
  CONSTRAINT auction_accounting_action_key UNIQUE (tenant_id,client_action_id),
  CONSTRAINT auction_accounting_reference_key UNIQUE (tenant_id,process_id,sale_id,statement_reference),
  CONSTRAINT auction_accounting_entry_key UNIQUE (tenant_id,entry_id),
  CONSTRAINT auction_accounting_title_key UNIQUE (tenant_id,title_id),
  CONSTRAINT auction_accounting_process_fkey FOREIGN KEY (tenant_id,process_id) REFERENCES impound_processes(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT auction_accounting_sale_fkey FOREIGN KEY (tenant_id,sale_id) REFERENCES auction_attempts(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT auction_accounting_actor_fkey FOREIGN KEY (tenant_id,recorded_by) REFERENCES users(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT auction_accounting_account_fkey FOREIGN KEY (tenant_id,account_id) REFERENCES financial_accounts(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT auction_accounting_title_fkey FOREIGN KEY (tenant_id,title_id) REFERENCES financial_titles(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT auction_accounting_entry_fkey FOREIGN KEY (tenant_id,entry_id) REFERENCES financial_entries(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT auction_accounting_reference_chk CHECK (length(trim(statement_reference)) BETWEEN 1 AND 120 AND statement_reference=upper(trim(statement_reference))),
  CONSTRAINT auction_accounting_amounts_chk CHECK (received_cents > 0 AND received_cents <= 999999999999
    AND debt_before_cents <= 9007199254740991 AND debt_before_cents >= received_cents AND remaining_debt_cents=debt_before_cents-received_cents),
  CONSTRAINT auction_accounting_snapshot_chk CHECK (COALESCE((snapshot ?& ARRAY['id','tenantId','processId','saleId','receivedCents','debtBeforeCents','remainingDebtCents','allocations','fingerprint','clientActionId','statementReference','accountId','titleId','entryId','actorId','currency','receivedAt','recordedAt']
    AND snapshot->>'id'=id::text AND snapshot->>'tenantId'=tenant_id::text AND snapshot->>'processId'=process_id::text
    AND snapshot->>'clientActionId'=client_action_id::text AND snapshot->>'statementReference'=statement_reference
    AND snapshot->>'accountId'=account_id::text AND snapshot->>'titleId'=title_id::text AND snapshot->>'entryId'=entry_id::text AND snapshot->>'actorId'=recorded_by::text
    AND (snapshot->>'recordedAt')::timestamptz=recorded_at AND (snapshot->>'receivedAt')::timestamptz IS NOT NULL
    AND snapshot->>'saleId'=sale_id::text AND (snapshot->>'receivedCents')::numeric=received_cents
    AND (snapshot->>'debtBeforeCents')::numeric=debt_before_cents AND (snapshot->>'remainingDebtCents')::numeric=remaining_debt_cents
    AND snapshot->>'fingerprint' ~ '^[0-9a-f]{64}$' AND jsonb_typeof(snapshot->'allocations')='array'
    AND jsonb_array_length(snapshot->'allocations') BETWEEN 1 AND 10000),false))
);
CREATE INDEX auction_accounting_process_idx ON auction_accounting_receipts(tenant_id,process_id,recorded_at);
ALTER TABLE auction_accounting_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE auction_accounting_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY auction_accounting_tenant_isolation ON auction_accounting_receipts
  USING (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid);
CREATE FUNCTION auction_accounting_no_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'auction accounting receipts are immutable' USING ERRCODE='restrict_violation'; END;
$$;
CREATE TRIGGER auction_accounting_no_mutation BEFORE UPDATE OR DELETE ON auction_accounting_receipts
  FOR EACH ROW EXECUTE FUNCTION auction_accounting_no_mutation();

-- Verificado ao COMMIT: o crédito não existe sem o recibo e a entrada financeira na mesma transação.
CREATE FUNCTION auction_accounting_check_credit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t UUID; p UUID; c UUID; paid NUMERIC; net NUMERIC; allocated NUMERIC; item JSONB;
BEGIN
  IF TG_TABLE_NAME='auction_accounting_receipts' THEN
    IF NOT EXISTS (SELECT 1 FROM auction_attempts s WHERE s.tenant_id=NEW.tenant_id AND s.process_id=NEW.process_id AND s.id=NEW.sale_id AND s.outcome='SOLD') THEN
      RAISE EXCEPTION 'auction accounting sale is outside process' USING ERRCODE='check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM financial_entries e JOIN financial_titles f ON f.tenant_id=e.tenant_id AND f.id=e.title_id
      WHERE e.tenant_id=NEW.tenant_id AND e.id=NEW.entry_id AND e.account_id=NEW.account_id AND e.title_id=NEW.title_id
        AND e.occurred_at=(NEW.snapshot->>'receivedAt')::timestamptz AND e.currency=NEW.snapshot->>'currency' AND f.currency=e.currency AND e.direction='in' AND e.amount*100=NEW.received_cents AND e.deleted_at IS NULL AND e.reversal_of IS NULL
        AND f.source_type='auction_accounting' AND f.source_id::text=NEW.id::text AND f.amount*100=NEW.received_cents
        AND f.paid_amount*100=NEW.received_cents AND f.status='paid') THEN
      RAISE EXCEPTION 'auction accounting money does not match receipt' USING ERRCODE='check_violation';
    END IF;
    IF (SELECT sum((x->>'amountCents')::numeric) FROM jsonb_array_elements(NEW.snapshot->'allocations') x) <> NEW.received_cents
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.snapshot->'allocations') x
        WHERE NOT (x ?& ARRAY['chargeId','amountCents']) OR (x->>'amountCents')::numeric <= 0
          OR (x->>'amountCents')::numeric <> trunc((x->>'amountCents')::numeric))
      OR (SELECT count(*)<>count(DISTINCT x->>'chargeId') FROM jsonb_array_elements(NEW.snapshot->'allocations') x) THEN
      RAISE EXCEPTION 'auction accounting allocations do not match receipt' USING ERRCODE='check_violation';
    END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(NEW.snapshot->'allocations') LOOP
      SELECT paid_amount*100 INTO paid FROM process_charges WHERE tenant_id=NEW.tenant_id AND process_id=NEW.process_id AND id=(item->>'chargeId')::uuid
        AND currency=NEW.snapshot->>'currency' AND (kind<>'ADJUSTMENT' OR client_action_id IS NOT NULL);
      IF NOT FOUND THEN RAISE EXCEPTION 'auction accounting charge is outside process' USING ERRCODE='check_violation'; END IF;
      SELECT coalesce(sum((a->>'amountCents')::numeric),0) INTO allocated FROM auction_accounting_receipts r,
        LATERAL jsonb_array_elements(r.snapshot->'allocations') a
        WHERE r.tenant_id=NEW.tenant_id AND r.process_id=NEW.process_id AND a->>'chargeId'=item->>'chargeId';
      IF paid <> allocated THEN RAISE EXCEPTION 'auction accounting credit differs from receipts' USING ERRCODE='check_violation'; END IF;
    END LOOP;
    RETURN NEW;
  END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.paid_amount=0 AND NEW.adjustment_of_charge_id IS NULL THEN RETURN NEW; END IF;
  ELSIF TG_OP='UPDATE' THEN
    IF (NEW.currency,NEW.kind,NEW.client_action_id,NEW.adjustment_of_charge_id) IS DISTINCT FROM
       (OLD.currency,OLD.kind,OLD.client_action_id,OLD.adjustment_of_charge_id)
       AND (NEW.paid_amount>0 OR OLD.paid_amount>0) THEN
      RAISE EXCEPTION 'funded charge terms are immutable' USING ERRCODE='restrict_violation';
    END IF;
    IF NEW.adjustment_of_charge_id IS DISTINCT FROM OLD.adjustment_of_charge_id AND EXISTS (
      SELECT 1 FROM process_charges p WHERE p.tenant_id=OLD.tenant_id AND p.process_id=OLD.process_id
        AND p.id=OLD.adjustment_of_charge_id AND p.paid_amount>0) THEN
      RAISE EXCEPTION 'funded adjustment binding is immutable' USING ERRCODE='restrict_violation';
    END IF;
    IF (NEW.tenant_id,NEW.process_id,NEW.id) IS DISTINCT FROM (OLD.tenant_id,OLD.process_id,OLD.id)
      AND (NEW.paid_amount>0 OR OLD.paid_amount>0) THEN
      RAISE EXCEPTION 'funded charge identity is immutable' USING ERRCODE='restrict_violation';
    END IF;
    IF NEW.paid_amount=OLD.paid_amount AND NEW.total_amount=OLD.total_amount AND NEW.adjustment_of_charge_id IS NULL THEN RETURN NEW; END IF;
  ELSIF OLD.paid_amount=0 AND OLD.adjustment_of_charge_id IS NULL THEN RETURN OLD;
  END IF;
  IF TG_OP='DELETE' THEN t:=OLD.tenant_id; p:=OLD.process_id; c:=coalesce(OLD.adjustment_of_charge_id,OLD.id);
  ELSE t:=NEW.tenant_id; p:=NEW.process_id; c:=coalesce(NEW.adjustment_of_charge_id,NEW.id); END IF;
  SELECT pc.paid_amount*100,(pc.total_amount+coalesce((SELECT sum(a.total_amount) FROM process_charges a
    WHERE a.tenant_id=t AND a.process_id=p AND a.adjustment_of_charge_id=pc.id),0))*100 INTO paid,net
    FROM process_charges pc WHERE pc.tenant_id=t AND pc.process_id=p AND pc.id=c;
  SELECT coalesce(sum((a->>'amountCents')::numeric),0) INTO allocated FROM auction_accounting_receipts r,
    LATERAL jsonb_array_elements(r.snapshot->'allocations') a
    WHERE r.tenant_id=t AND r.process_id=p AND a->>'chargeId'=c::text;
  IF coalesce(paid,0) <> allocated OR coalesce(paid,0)>GREATEST(coalesce(net,0),0) THEN
    RAISE EXCEPTION 'auction accounting credit is not funded' USING ERRCODE='check_violation';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER auction_accounting_receipt_credit AFTER INSERT ON auction_accounting_receipts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION auction_accounting_check_credit();
CREATE CONSTRAINT TRIGGER auction_accounting_charge_credit AFTER INSERT OR UPDATE OR DELETE ON process_charges
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION auction_accounting_check_credit();
COMMIT;
