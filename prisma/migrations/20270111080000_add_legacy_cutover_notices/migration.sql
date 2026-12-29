-- Reversão antes do uso: suspender o produtor, conferir que não há pendências
-- e, com a organização aberta, drenar os avisos; então DROP a tabela.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE public.legacy_cutover_notices (
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id UUID NOT NULL,
  origin TEXT NOT NULL,
  external_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  envelope_ref TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  consumed_at TIMESTAMPTZ,
  CONSTRAINT legacy_cutover_notices_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT legacy_cutover_notices_dedup_key UNIQUE (tenant_id, origin, external_id),
  CONSTRAINT legacy_cutover_notices_kind_chk CHECK (kind IN ('payment', 'invoice', 'notice')),
  CONSTRAINT legacy_cutover_notices_envelope_chk CHECK (envelope_ref ~ '^[a-zA-Z0-9_-]{1,120}$')
);

ALTER TABLE public.legacy_cutover_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.legacy_cutover_notices FORCE ROW LEVEL SECURITY;
CREATE POLICY legacy_cutover_notices_tenant_isolation ON public.legacy_cutover_notices
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;