
BEGIN;

-- Freeze the source from the backfill through trigger installation.
LOCK TABLE public.fiscal_documents IN SHARE ROW EXCLUSIVE MODE;
-- Abort if the migrating role cannot independently verify the complete source.
SET LOCAL row_security = off;

CREATE TABLE public.fiscal_sequences (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  issuer_document text NOT NULL,
  document_type text NOT NULL DEFAULT 'CTE',
  model integer NOT NULL DEFAULT 57,
  series text NOT NULL,
  environment text NOT NULL,
  next_number integer NOT NULL,
  confirmed_last_number integer NOT NULL,
  confirmed_by uuid NOT NULL,
  initialized_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT fiscal_sequences_pkey PRIMARY KEY (tenant_id, issuer_document, document_type, model, series, environment),
  CONSTRAINT fiscal_sequences_actor_fkey FOREIGN KEY (tenant_id, confirmed_by) REFERENCES public.users(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT fiscal_sequences_identity_chk CHECK (issuer_document ~ '^[0-9]{14}$' AND document_type = 'CTE' AND model = 57 AND btrim(series) <> '' AND btrim(environment) <> ''),
  CONSTRAINT fiscal_sequences_number_chk CHECK (confirmed_last_number >= 0 AND next_number > confirmed_last_number)
);

CREATE TABLE public.fiscal_cte_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  process_id uuid NOT NULL,
  yard_id uuid NOT NULL,
  profile_version integer NOT NULL,
  confirmation_version integer NOT NULL,
  issuer_document text NOT NULL,
  document_type text NOT NULL DEFAULT 'CTE',
  model integer NOT NULL DEFAULT 57,
  series text NOT NULL,
  environment text NOT NULL,
  number integer NOT NULL,
  status text NOT NULL DEFAULT 'DRAFT',
  total_amount decimal(12,2) NOT NULL,
  currency text NOT NULL DEFAULT 'BRL',
  recipient_role text NOT NULL,
  recipient_snapshot jsonb NOT NULL,
  service_snapshot jsonb NOT NULL,
  actor_id uuid NOT NULL,
  client_action_id text NOT NULL,
  payload_digest text NOT NULL,
  dispatch_state text NOT NULL DEFAULT 'PENDING',
  dispatch_generation integer NOT NULL DEFAULT 0,
  dispatch_lease_until timestamptz(6),
  external_id text,
  access_key text,
  failure_code text,
  confirmed_at timestamptz(6),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT fiscal_cte_documents_tenant_id_key UNIQUE (tenant_id,id),
  CONSTRAINT fiscal_cte_documents_actor_action_key UNIQUE (tenant_id,actor_id,client_action_id),
  CONSTRAINT fiscal_cte_documents_process_fkey FOREIGN KEY (tenant_id,process_id) REFERENCES public.impound_processes(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT fiscal_cte_documents_yard_fkey FOREIGN KEY (tenant_id,yard_id) REFERENCES public.yards(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT fiscal_cte_documents_actor_fkey FOREIGN KEY (tenant_id,actor_id) REFERENCES public.users(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT fiscal_cte_documents_profile_fkey FOREIGN KEY (tenant_id,profile_version) REFERENCES public.fiscal_cte_profiles(tenant_id,version) ON DELETE RESTRICT,
  CONSTRAINT fiscal_cte_documents_confirmation_fkey FOREIGN KEY (tenant_id,process_id,confirmation_version) REFERENCES public.fiscal_cte_transport_confirmations(tenant_id,process_id,version) ON DELETE RESTRICT,
  CONSTRAINT fiscal_cte_documents_sequence_fkey FOREIGN KEY (tenant_id,issuer_document,document_type,model,series,environment) REFERENCES public.fiscal_sequences(tenant_id,issuer_document,document_type,model,series,environment) ON DELETE RESTRICT,
  CONSTRAINT fiscal_cte_documents_status_chk CHECK (status IN ('DRAFT','PROCESSING','UNKNOWN','CONFIRMED','REJECTED','CANCELLED')),
  CONSTRAINT fiscal_cte_documents_amount_chk CHECK (total_amount > 0),
  CONSTRAINT fiscal_cte_documents_currency_chk CHECK (btrim(currency) <> ''),
  CONSTRAINT fiscal_cte_documents_number_chk CHECK (number > 0),
  CONSTRAINT fiscal_cte_documents_recipient_chk CHECK (recipient_role IN ('OWNER','ATTORNEY','DRIVER')),
  CONSTRAINT fiscal_cte_documents_dispatch_chk CHECK (dispatch_state IN ('PENDING','LEASED','SENT','UNKNOWN','DONE','REJECTED') AND dispatch_generation >= 0)
);

CREATE UNIQUE INDEX fiscal_cte_active_process_key
  ON public.fiscal_cte_documents (tenant_id,process_id) WHERE status NOT IN ('REJECTED','CANCELLED');
CREATE UNIQUE INDEX fiscal_cte_documents_issued_number_key
  ON public.fiscal_cte_documents (tenant_id,issuer_document,document_type,model,series,environment,number) WHERE status <> 'REJECTED';
CREATE INDEX fiscal_cte_documents_dispatch_idx
  ON public.fiscal_cte_documents (tenant_id,dispatch_state,dispatch_lease_until);

CREATE TABLE public.fiscal_cte_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  document_id uuid NOT NULL,
  charge_id uuid NOT NULL,
  classification_id uuid NOT NULL,
  amount_snapshot decimal(12,2) NOT NULL,
  CONSTRAINT fiscal_cte_items_document_charge_key UNIQUE (tenant_id,document_id,charge_id),
  CONSTRAINT fiscal_cte_items_amount_chk CHECK (amount_snapshot > 0),
  CONSTRAINT fiscal_cte_items_document_fkey FOREIGN KEY (tenant_id,document_id) REFERENCES public.fiscal_cte_documents(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT fiscal_cte_items_charge_fkey FOREIGN KEY (tenant_id,charge_id) REFERENCES public.process_charges(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT fiscal_cte_items_classification_fkey FOREIGN KEY (tenant_id,classification_id) REFERENCES public.fiscal_service_classifications(tenant_id,id) ON DELETE RESTRICT
);

CREATE TABLE public.fiscal_charge_uses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  charge_id uuid NOT NULL,
  document_type text NOT NULL,
  document_id uuid NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  released_at timestamptz(6),
  -- Preserve fiscal history across state changes. Physical ledger removal retains its existing semantics.
  CONSTRAINT fiscal_charge_uses_charge_fkey FOREIGN KEY (tenant_id,charge_id) REFERENCES public.process_charges(tenant_id,id) ON DELETE CASCADE,
  CONSTRAINT fiscal_charge_uses_type_chk CHECK (document_type IN ('CTE','NFSE')),
  CONSTRAINT fiscal_charge_uses_release_chk CHECK (released_at IS NULL OR released_at >= created_at)
);

CREATE UNIQUE INDEX fiscal_charge_uses_one_active
  ON public.fiscal_charge_uses (tenant_id,charge_id) WHERE released_at IS NULL;
CREATE INDEX fiscal_charge_uses_document_idx
  ON public.fiscal_charge_uses (tenant_id,document_type,document_id) WHERE released_at IS NULL;

ALTER TABLE public.fiscal_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_sequences FORCE ROW LEVEL SECURITY;
CREATE POLICY fiscal_sequences_tenant_isolation ON public.fiscal_sequences
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE public.fiscal_cte_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_cte_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY fiscal_cte_documents_tenant_isolation ON public.fiscal_cte_documents
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE public.fiscal_cte_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_cte_items FORCE ROW LEVEL SECURITY;
CREATE POLICY fiscal_cte_items_tenant_isolation ON public.fiscal_cte_items
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE public.fiscal_charge_uses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_charge_uses FORCE ROW LEVEL SECURITY;
CREATE POLICY fiscal_charge_uses_tenant_isolation ON public.fiscal_charge_uses
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

DO $$
DECLARE
  source_tenant uuid;
  prior_tenant text := current_setting('app.current_tenant_id', true);
BEGIN
  FOR source_tenant IN SELECT DISTINCT tenant_id FROM public.fiscal_documents LOOP
    PERFORM set_config('app.current_tenant_id', source_tenant::text, true);
    INSERT INTO public.fiscal_charge_uses (tenant_id,charge_id,document_type,document_id,created_at)
      SELECT tenant_id,charge_id,'NFSE',id,created_at FROM public.fiscal_documents
      WHERE tenant_id = source_tenant AND status NOT IN ('REJECTED','CANCELLED');
  END LOOP;

  IF EXISTS (
    (SELECT tenant_id,charge_id,id FROM public.fiscal_documents WHERE status NOT IN ('REJECTED','CANCELLED')
     EXCEPT
     SELECT tenant_id,charge_id,document_id FROM public.fiscal_charge_uses WHERE released_at IS NULL AND document_type = 'NFSE')
    UNION ALL
    (SELECT tenant_id,charge_id,document_id FROM public.fiscal_charge_uses WHERE released_at IS NULL AND document_type = 'NFSE'
     EXCEPT
     SELECT tenant_id,charge_id,id FROM public.fiscal_documents WHERE status NOT IN ('REJECTED','CANCELLED'))
  ) THEN
    RAISE EXCEPTION 'Fiscal charge occupancy backfill does not match active NFS-e';
  END IF;

  PERFORM set_config('app.current_tenant_id', COALESCE(prior_tenant, ''), true);
END;
$$;

CREATE FUNCTION public.fiscal_track_nfse_charge_use() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  was_live boolean := false;
  is_live boolean := false;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    was_live := OLD.status NOT IN ('REJECTED','CANCELLED');
  END IF;
  IF TG_OP <> 'DELETE' THEN
    is_live := NEW.status NOT IN ('REJECTED','CANCELLED');
  END IF;
  IF TG_OP = 'UPDATE' AND
    (OLD.tenant_id,OLD.id,OLD.charge_id) IS DISTINCT FROM (NEW.tenant_id,NEW.id,NEW.charge_id) THEN
    RAISE check_violation USING MESSAGE = 'Fiscal document charge identity is immutable';
  END IF;
  IF was_live AND NOT is_live THEN
    UPDATE public.fiscal_charge_uses SET released_at = GREATEST(clock_timestamp(), created_at)
      WHERE tenant_id = OLD.tenant_id AND document_type = 'NFSE' AND document_id = OLD.id AND released_at IS NULL;
  ELSIF is_live AND NOT was_live THEN
    INSERT INTO public.fiscal_charge_uses (tenant_id,charge_id,document_type,document_id)
      VALUES (NEW.tenant_id,NEW.charge_id,'NFSE',NEW.id);
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER fiscal_documents_track_charge_use
  AFTER INSERT OR UPDATE OR DELETE ON public.fiscal_documents
  FOR EACH ROW EXECUTE FUNCTION public.fiscal_track_nfse_charge_use();

CREATE FUNCTION public.fiscal_track_cte_item_charge_use() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  parent_process uuid;
  parent_status text;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE check_violation USING MESSAGE = 'CT-e items are immutable';
  END IF;
  SELECT process_id, status INTO STRICT parent_process, parent_status
    FROM public.fiscal_cte_documents WHERE tenant_id = NEW.tenant_id AND id = NEW.document_id
    FOR UPDATE;
  IF parent_status <> 'DRAFT' OR NOT EXISTS (
    SELECT 1 FROM public.process_charges
      WHERE tenant_id = NEW.tenant_id AND id = NEW.charge_id AND process_id = parent_process
  ) THEN
    RAISE check_violation USING MESSAGE = 'CT-e items require a draft and a charge of the same process';
  END IF;
  INSERT INTO public.fiscal_charge_uses (tenant_id,charge_id,document_type,document_id)
    VALUES (NEW.tenant_id,NEW.charge_id,'CTE',NEW.document_id);
  RETURN NULL;
END;
$$;

CREATE TRIGGER fiscal_cte_items_track_charge_use
  AFTER INSERT OR UPDATE OR DELETE ON public.fiscal_cte_items
  FOR EACH ROW EXECUTE FUNCTION public.fiscal_track_cte_item_charge_use();

CREATE FUNCTION public.fiscal_track_cte_charge_uses() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF (OLD.tenant_id,OLD.id,OLD.process_id,OLD.yard_id,OLD.issuer_document,OLD.document_type,OLD.model,OLD.series,OLD.environment,OLD.number)
    IS DISTINCT FROM
     (NEW.tenant_id,NEW.id,NEW.process_id,NEW.yard_id,NEW.issuer_document,NEW.document_type,NEW.model,NEW.series,NEW.environment,NEW.number) THEN
    RAISE check_violation USING MESSAGE = 'CT-e document identity is immutable';
  END IF;
  IF OLD.status NOT IN ('REJECTED','CANCELLED') AND NEW.status IN ('REJECTED','CANCELLED') THEN
    UPDATE public.fiscal_charge_uses SET released_at = GREATEST(clock_timestamp(), created_at)
      WHERE tenant_id = NEW.tenant_id AND document_type = 'CTE' AND document_id = NEW.id AND released_at IS NULL;
  ELSIF OLD.status IN ('REJECTED','CANCELLED') AND NEW.status NOT IN ('REJECTED','CANCELLED') THEN
    INSERT INTO public.fiscal_charge_uses (tenant_id,charge_id,document_type,document_id)
      SELECT tenant_id,charge_id,'CTE',document_id FROM public.fiscal_cte_items
      WHERE tenant_id = NEW.tenant_id AND document_id = NEW.id ORDER BY charge_id;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER fiscal_cte_documents_track_charge_uses
  AFTER UPDATE ON public.fiscal_cte_documents
  FOR EACH ROW EXECUTE FUNCTION public.fiscal_track_cte_charge_uses();

CREATE FUNCTION public.fiscal_charge_uses_guard_write() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF pg_trigger_depth() < 2 THEN
    RAISE insufficient_privilege USING MESSAGE = 'Fiscal charge occupancy is maintained by fiscal document triggers';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER fiscal_charge_uses_guard_write
  BEFORE INSERT OR UPDATE OR DELETE ON public.fiscal_charge_uses
  FOR EACH ROW EXECUTE FUNCTION public.fiscal_charge_uses_guard_write();

COMMIT;
