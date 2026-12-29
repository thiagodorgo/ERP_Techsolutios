-- Reversal before use: remove the admission adapter, then drop this table.
-- A nonempty table must be reconciled before reversal.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE public.legacy_cutover_admissions (
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id UUID NOT NULL,
  edge TEXT NOT NULL,
  admitted_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT legacy_cutover_admissions_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT legacy_cutover_admissions_edge_chk CHECK (edge IN ('http', 'job', 'dispatch'))
);

ALTER TABLE public.legacy_cutover_admissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.legacy_cutover_admissions FORCE ROW LEVEL SECURITY;
CREATE POLICY legacy_cutover_admissions_tenant_isolation ON public.legacy_cutover_admissions
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
