-- A fila do Console persiste por organização. A decisão herda o escopo da pendência.
BEGIN;

ALTER TABLE public.billing_provider_reconciliations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_provider_reconciliations FORCE ROW LEVEL SECURITY;

CREATE POLICY billing_provider_reconciliations_tenant_isolation
  ON public.billing_provider_reconciliations
  USING (tenant_id = public.app_current_tenant_id())
  WITH CHECK (tenant_id = public.app_current_tenant_id());

ALTER TABLE public.billing_provider_reconciliation_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_provider_reconciliation_decisions FORCE ROW LEVEL SECURITY;

CREATE POLICY billing_provider_reconciliation_decisions_tenant_isolation
  ON public.billing_provider_reconciliation_decisions
  USING (EXISTS (
    SELECT 1 FROM public.billing_provider_reconciliations AS parent
    WHERE parent.id = billing_provider_reconciliation_decisions.reconciliation_id
      AND parent.tenant_id = public.app_current_tenant_id()
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.billing_provider_reconciliations AS parent
    WHERE parent.id = billing_provider_reconciliation_decisions.reconciliation_id
      AND parent.tenant_id = public.app_current_tenant_id()
  ));

COMMIT;
