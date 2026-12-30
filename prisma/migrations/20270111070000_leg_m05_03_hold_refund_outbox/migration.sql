BEGIN;

-- B-LEG-M05-03 F2 — hold/release, estorno por parte e caixa de saída (só captura).
-- Escopo = SÓ CAPTURA: grava o release, o estorno e uma linha de payout_outbox_events
-- PENDING na MESMA transação do dinheiro. NENHUM drenador, NENHUMA chamada HTTP/SDK ao
-- provedor. O drenador é do M05-11 (F2 nunca grava SENT).
-- ADITIVA / UP-ONLY: CREATE TABLE (NOVAS) + ALTER ADD COLUMN + CREATE OR REPLACE do gatilho
-- de ciclo de vida do hold (preserva o comportamento de charges/allocations) + UNIQUEs
-- tenant-first + FKs RESTRICT + CHECKs + triggers de imutabilidade/completude/teto + RLS
-- ENABLE+FORCE+POLICY. ZERO DROP, ZERO DELETE de dado financeiro, ZERO toque em tabela
-- preexistente além do ALTER aditivo.

-- 1. Vínculo físico do hold ao split do provedor (âncora M45).
ALTER TABLE payout_holds ADD COLUMN provider_split_ref text;

-- 2. Ciclo de vida do hold: só remaining_amount (não-crescente) e transições de status
-- DUE→RELEASED/CANCELLED passam; charges/allocations seguem exatamente como antes, e o
-- restante permanece imutável. (G2: soltar duas vezes não paga duas vezes; soma de solto e
-- estornado nunca passa do retido — remaining_amount nunca fica negativo.)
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

-- 3. Caixa de saída de captura do repasse (clone do precedente impound_outbox_events).
CREATE TABLE payout_outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  event_type text NOT NULL,
  schema_version integer NOT NULL DEFAULT 1,
  payload jsonb NOT NULL,
  target text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING',
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  idempotency_key text NOT NULL,
  CONSTRAINT payout_outbox_events_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT payout_outbox_events_tenant_idempotency_key UNIQUE (tenant_id, idempotency_key),
  CONSTRAINT payout_outbox_events_tenant_id_fkey FOREIGN KEY (tenant_id)
    REFERENCES tenants (id) ON DELETE RESTRICT,
  CONSTRAINT payout_outbox_events_aggregate_check CHECK (aggregate_type IN ('hold_release', 'refund')),
  CONSTRAINT payout_outbox_events_status_check CHECK (status IN ('PENDING', 'CANCELLED', 'SENT', 'FAILED')),
  CONSTRAINT payout_outbox_events_attempts_check CHECK (attempts >= 0),
  CONSTRAINT payout_outbox_events_schema_version_check CHECK (schema_version >= 1),
  CONSTRAINT payout_outbox_events_idempotency_check CHECK (btrim(idempotency_key) <> '')
);
CREATE INDEX payout_outbox_events_tenant_aggregate_idx ON payout_outbox_events (tenant_id, aggregate_type, aggregate_id);
CREATE INDEX payout_outbox_events_tenant_status_idx ON payout_outbox_events (tenant_id, status);

-- 4. Um pedido ativo por hold; pedidos cancelados ficam no histórico.
CREATE TABLE payout_hold_releases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  hold_id uuid NOT NULL,
  outbox_event_id uuid NOT NULL,
  rule_snapshot jsonb,
  released_amount numeric(12,2) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payout_hold_releases_tenant_id_id_key UNIQUE (tenant_id, id),
  cancelled_at timestamptz,
  CONSTRAINT payout_hold_release_event_unique UNIQUE (tenant_id, outbox_event_id),
  CONSTRAINT payout_hold_releases_tenant_hold_fkey FOREIGN KEY (tenant_id, hold_id)
    REFERENCES payout_holds (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT payout_hold_releases_tenant_outbox_fkey FOREIGN KEY (tenant_id, outbox_event_id)
    REFERENCES payout_outbox_events (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT payout_hold_release_amount_check CHECK (released_amount > 0 AND released_amount < 'NaN'::numeric)
);

CREATE UNIQUE INDEX payout_hold_release_unique ON payout_hold_releases (tenant_id, hold_id)
  WHERE cancelled_at IS NULL;

-- 5. Cabeça idempotente por organização + cobrança + referência externa.
CREATE TABLE payout_refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  charge_id uuid NOT NULL,
  intent_id uuid NOT NULL,
  process_id uuid NOT NULL,
  refund_ref text NOT NULL,
  amount numeric(12,2) NOT NULL,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payout_refunds_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT payout_refund_head_unique UNIQUE (tenant_id, charge_id, refund_ref),
  CONSTRAINT payout_refunds_tenant_charge_fkey FOREIGN KEY (tenant_id, charge_id, intent_id, process_id)
    REFERENCES payout_charges (tenant_id, id, intent_id, process_id) ON DELETE RESTRICT,
  CONSTRAINT payout_refunds_amount_check CHECK (amount > 0 AND amount < 'NaN'::numeric),
  CONSTRAINT payout_refunds_reason_check CHECK (btrim(reason) <> ''),
  CONSTRAINT payout_refunds_status_check CHECK (
    status IN ('PENDING', 'PROCESSING', 'REFUNDED', 'FAILED', 'RECOVERY_PENDING')
  )
);
CREATE INDEX payout_refunds_tenant_charge_idx ON payout_refunds (tenant_id, charge_id);

-- 6. Parte do estorno contra uma allocation já liquidada/creditada.
CREATE TABLE payout_refund_parts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  refund_id uuid NOT NULL,
  allocation_id uuid NOT NULL,
  amount numeric(12,2) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payout_refund_parts_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT payout_refund_part_unique UNIQUE (tenant_id, refund_id, allocation_id),
  CONSTRAINT payout_refund_parts_tenant_refund_fkey FOREIGN KEY (tenant_id, refund_id)
    REFERENCES payout_refunds (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT payout_refund_parts_tenant_allocation_fkey FOREIGN KEY (tenant_id, allocation_id)
    REFERENCES payout_allocations (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT payout_refund_part_amount_check CHECK (amount > 0 AND amount < 'NaN'::numeric)
);

-- 7. Parte do estorno contra o hold (estorno antes do despacho reduz o hold).
CREATE TABLE payout_hold_refund_parts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  refund_id uuid NOT NULL,
  hold_id uuid NOT NULL,
  amount numeric(12,2) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payout_hold_refund_parts_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT payout_hold_refund_part_unique UNIQUE (tenant_id, refund_id, hold_id),
  CONSTRAINT payout_hold_refund_parts_tenant_refund_fkey FOREIGN KEY (tenant_id, refund_id)
    REFERENCES payout_refunds (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT payout_hold_refund_parts_tenant_hold_fkey FOREIGN KEY (tenant_id, hold_id)
    REFERENCES payout_holds (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT payout_hold_refund_part_amount_check CHECK (amount > 0 AND amount < 'NaN'::numeric)
);

-- 8. Completude no banco (G3): a soma das partes é exatamente o total da cabeça, conferida no COMMIT.
CREATE FUNCTION payout_refund_check_complete() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parts numeric;
BEGIN
  SELECT COALESCE(SUM(p.amount), 0) + COALESCE(
    (SELECT SUM(h.amount) FROM payout_hold_refund_parts h
      WHERE h.tenant_id = NEW.tenant_id AND h.refund_id = NEW.id), 0
  ) INTO parts
  FROM payout_refund_parts p
  WHERE p.tenant_id = NEW.tenant_id AND p.refund_id = NEW.id;
  IF parts <> NEW.amount THEN
    RAISE EXCEPTION 'payout_refund_incomplete' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER payout_refund_completeness_trigger
  AFTER INSERT ON payout_refunds
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payout_refund_check_complete();

-- 9. Teto por parte (G3): não estornar mais que o liquidado na allocation.
CREATE FUNCTION payout_refund_part_cap() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  refunded numeric;
  settled numeric;
BEGIN
  SELECT COALESCE(SUM(p.amount), 0) INTO refunded FROM payout_refund_parts p
    WHERE p.tenant_id = NEW.tenant_id AND p.allocation_id = NEW.allocation_id;
  SELECT COALESCE(SUM(s.credited_amount), 0) INTO settled FROM payout_settlements s
    WHERE s.tenant_id = NEW.tenant_id AND s.allocation_id = NEW.allocation_id;
  IF refunded > settled THEN
    RAISE EXCEPTION 'payout_refund_part_exceeds_settled' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER payout_refund_part_teto_trigger
  AFTER INSERT ON payout_refund_parts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payout_refund_part_cap();

-- 10. Teto do hold (G2): solto + estornado nunca passa do retido.
CREATE FUNCTION payout_hold_draw_cap() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  drawn numeric;
  held numeric;
BEGIN
  SELECT COALESCE(SUM(h.amount), 0) + COALESCE(
    (SELECT SUM(r.released_amount) FROM payout_hold_releases r
      WHERE r.tenant_id = NEW.tenant_id AND r.hold_id = NEW.hold_id), 0
  ) INTO drawn
  FROM payout_hold_refund_parts h
  WHERE h.tenant_id = NEW.tenant_id AND h.hold_id = NEW.hold_id;
  SELECT amount INTO held FROM payout_holds WHERE tenant_id = NEW.tenant_id AND id = NEW.hold_id;
  IF drawn > held THEN
    RAISE EXCEPTION 'payout_hold_draw_exceeds_hold' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER payout_hold_draw_cap_trigger
  AFTER INSERT ON payout_hold_refund_parts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payout_hold_draw_cap();

-- 11. Imutabilidade das partes e do release (nunca DELETE de dado financeiro).
CREATE FUNCTION payout_f2_reject_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'payout_f2_part_immutable' USING ERRCODE = '23514';
END;
$$;
CREATE FUNCTION payout_hold_release_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  hold_row payout_holds%ROWTYPE;
  event_row payout_outbox_events%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payout_hold_release_history_immutable' USING ERRCODE = '23001';
  END IF;
  SELECT * INTO STRICT hold_row FROM payout_holds
    WHERE tenant_id = NEW.tenant_id AND id = NEW.hold_id FOR UPDATE;
  SELECT * INTO STRICT event_row FROM payout_outbox_events
    WHERE tenant_id = NEW.tenant_id AND id = NEW.outbox_event_id
      AND aggregate_type = 'hold_release' AND aggregate_id = NEW.hold_id AND event_type = 'hold_release';
  IF TG_OP = 'INSERT' THEN
    IF NEW.cancelled_at IS NULL AND hold_row.status = 'DUE' AND hold_row.remaining_amount > 0
      AND NEW.released_amount = hold_row.remaining_amount AND event_row.status = 'PENDING' AND event_row.attempts = 0 THEN
      RETURN NEW;
    END IF;
  ELSIF OLD.cancelled_at IS NULL AND NEW.cancelled_at IS NOT NULL
    AND (to_jsonb(NEW) - 'cancelled_at') = (to_jsonb(OLD) - 'cancelled_at')
    AND event_row.status = 'CANCELLED' AND event_row.attempts = 0 THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'payout_hold_release_history_immutable' USING ERRCODE = '23001';
END;
$$;
CREATE TRIGGER payout_hold_release_history_immutable BEFORE INSERT OR UPDATE OR DELETE ON payout_hold_releases
  FOR EACH ROW EXECUTE FUNCTION payout_hold_release_guard();
CREATE TRIGGER payout_refund_part_history_immutable BEFORE UPDATE OR DELETE ON payout_refund_parts
  FOR EACH ROW EXECUTE FUNCTION payout_f2_reject_change();
CREATE TRIGGER payout_hold_refund_part_history_immutable BEFORE UPDATE OR DELETE ON payout_hold_refund_parts
  FOR EACH ROW EXECUTE FUNCTION payout_f2_reject_change();

-- 12. Cabeça do estorno: só o status muda (fora isso é imutável; DELETE proibido).
CREATE FUNCTION payout_refund_head_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payout_refund_head_immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.tenant_id = OLD.tenant_id AND NEW.id = OLD.id
     AND NEW.charge_id = OLD.charge_id AND NEW.intent_id = OLD.intent_id AND NEW.process_id = OLD.process_id
     AND NEW.refund_ref = OLD.refund_ref AND NEW.amount = OLD.amount AND NEW.reason = OLD.reason
     AND NEW.created_at = OLD.created_at
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'payout_refund_head_immutable' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER payout_refund_head_history_immutable BEFORE UPDATE OR DELETE ON payout_refunds
  FOR EACH ROW EXECUTE FUNCTION payout_refund_head_guard();

-- 13. Outbox: DELETE SEMPRE vedado; só status/attempts/last_error mudam (captura imutável).
CREATE FUNCTION payout_outbox_events_block_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'payout_outbox_events forbids DELETE' USING ERRCODE = 'restrict_violation';
END;
$$;
CREATE TRIGGER payout_outbox_events_block_delete BEFORE DELETE ON payout_outbox_events
  FOR EACH ROW EXECUTE FUNCTION payout_outbox_events_block_delete();

CREATE FUNCTION payout_outbox_events_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.status = 'CANCELLED' AND NEW.status IS DISTINCT FROM OLD.status)
     OR (NEW.status = 'CANCELLED' AND OLD.status <> 'CANCELLED'
       AND (OLD.status <> 'PENDING' OR OLD.attempts <> 0 OR NEW.attempts <> 0))
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.aggregate_id IS DISTINCT FROM OLD.aggregate_id
     OR NEW.payload IS DISTINCT FROM OLD.payload
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.aggregate_type IS DISTINCT FROM OLD.aggregate_type
     OR NEW.aggregate_id IS DISTINCT FROM OLD.aggregate_id
     OR NEW.event_type IS DISTINCT FROM OLD.event_type
     OR NEW.occurred_at IS DISTINCT FROM OLD.occurred_at
     OR NEW.schema_version IS DISTINCT FROM OLD.schema_version
     OR NEW.target IS DISTINCT FROM OLD.target
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
  THEN
    RAISE EXCEPTION 'payout_outbox_events: only status/attempts/last_error may change' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER payout_outbox_events_guard_update BEFORE UPDATE ON payout_outbox_events
  FOR EACH ROW EXECUTE FUNCTION payout_outbox_events_guard_update();

-- 14. RLS ENABLE+FORCE+POLICY para as cinco tabelas (obrigatório no censo de RLS).
CREATE FUNCTION payout_hold_release_check_cancellation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.aggregate_type = 'hold_release' AND NEW.status = 'CANCELLED'
    AND NOT EXISTS (SELECT 1 FROM payout_hold_releases r
      WHERE r.tenant_id = NEW.tenant_id AND r.outbox_event_id = NEW.id
        AND r.hold_id = NEW.aggregate_id AND r.cancelled_at IS NOT NULL)
  THEN
    RAISE EXCEPTION 'payout_hold_release_cancellation_incomplete' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER payout_hold_release_cancellation_trigger
  AFTER UPDATE ON payout_outbox_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payout_hold_release_check_cancellation();

ALTER TABLE payout_outbox_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE payout_outbox_events FORCE ROW LEVEL SECURITY;
CREATE POLICY payout_outbox_events_tenant ON payout_outbox_events
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE payout_hold_releases ENABLE ROW LEVEL SECURITY;
ALTER TABLE payout_hold_releases FORCE ROW LEVEL SECURITY;
CREATE POLICY payout_hold_releases_tenant ON payout_hold_releases
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE payout_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE payout_refunds FORCE ROW LEVEL SECURITY;
CREATE POLICY payout_refunds_tenant ON payout_refunds
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE payout_refund_parts ENABLE ROW LEVEL SECURITY;
ALTER TABLE payout_refund_parts FORCE ROW LEVEL SECURITY;
CREATE POLICY payout_refund_parts_tenant ON payout_refund_parts
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE payout_hold_refund_parts ENABLE ROW LEVEL SECURITY;
ALTER TABLE payout_hold_refund_parts FORCE ROW LEVEL SECURITY;
CREATE POLICY payout_hold_refund_parts_tenant ON payout_hold_refund_parts
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;