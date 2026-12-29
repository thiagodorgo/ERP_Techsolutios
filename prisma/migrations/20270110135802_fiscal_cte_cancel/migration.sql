
BEGIN;

CREATE TABLE public.fiscal_cte_cancel_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  document_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  client_action_id text NOT NULL,
  payload_digest text NOT NULL,
  reason text NOT NULL,
  stable_key text NOT NULL,
  state text NOT NULL DEFAULT 'PENDING',
  failure_code text,
  generation integer NOT NULL DEFAULT 1,
  lease_until timestamptz(6),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT fiscal_cte_cancel_actions_actor_action_key UNIQUE (tenant_id,actor_id,client_action_id),
  CONSTRAINT fiscal_cte_cancel_actions_document_id_key UNIQUE (tenant_id,document_id,id),
  CONSTRAINT fiscal_cte_cancel_actions_document_fkey FOREIGN KEY (tenant_id,document_id) REFERENCES public.fiscal_cte_documents(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT fiscal_cte_cancel_actions_actor_fkey FOREIGN KEY (tenant_id,actor_id) REFERENCES public.users(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT fiscal_cte_cancel_actions_state_chk CHECK (state IN ('PENDING','UNKNOWN','COMPLETED','FAILED')),
  CONSTRAINT fiscal_cte_cancel_actions_reason_chk CHECK (NULLIF(btrim(reason), '') IS NOT NULL),
  CONSTRAINT fiscal_cte_cancel_actions_generation_chk CHECK (generation > 0)
);

CREATE UNIQUE INDEX fiscal_cte_cancel_actions_open_key
  ON public.fiscal_cte_cancel_actions (tenant_id,document_id) WHERE state IN ('PENDING','UNKNOWN');
CREATE INDEX fiscal_cte_cancel_actions_due_idx
  ON public.fiscal_cte_cancel_actions (tenant_id,lease_until,created_at) WHERE state IN ('PENDING','UNKNOWN');

ALTER TABLE public.fiscal_cte_documents
  ADD COLUMN cancelled_at timestamptz(6),
  ADD COLUMN cancel_reason text,
  ADD COLUMN cancel_action_id uuid,
  ADD CONSTRAINT fiscal_cte_documents_cancel_action_fkey FOREIGN KEY (tenant_id,id,cancel_action_id)
    REFERENCES public.fiscal_cte_cancel_actions(tenant_id,document_id,id) ON DELETE RESTRICT,
  ADD CONSTRAINT fiscal_cte_documents_cancelled_at_chk CHECK (status <> 'CANCELLED' OR cancelled_at IS NOT NULL);

ALTER TABLE public.fiscal_cte_cancel_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_cte_cancel_actions FORCE ROW LEVEL SECURITY;
CREATE POLICY fiscal_cte_cancel_actions_tenant_isolation ON public.fiscal_cte_cancel_actions
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

CREATE FUNCTION public.fiscal_cte_cancel_action_immutable() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.state IN ('COMPLETED','FAILED') THEN
    RAISE check_violation USING MESSAGE = 'CT-e cancellation history is append-only';
  END IF;
  IF (OLD.tenant_id,OLD.document_id,OLD.actor_id,OLD.client_action_id,OLD.id,OLD.reason,OLD.payload_digest,OLD.stable_key,OLD.created_at)
    IS DISTINCT FROM
     (NEW.tenant_id,NEW.document_id,NEW.actor_id,NEW.client_action_id,NEW.id,NEW.reason,NEW.payload_digest,NEW.stable_key,NEW.created_at) THEN
    RAISE check_violation USING MESSAGE = 'CT-e cancellation identity is immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER fiscal_cte_cancel_action_immutable
  BEFORE UPDATE OR DELETE ON public.fiscal_cte_cancel_actions
  FOR EACH ROW EXECUTE FUNCTION public.fiscal_cte_cancel_action_immutable();

COMMIT;
