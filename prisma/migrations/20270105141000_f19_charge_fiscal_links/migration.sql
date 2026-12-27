BEGIN;

ALTER TABLE public.fiscal_service_classifications
  ADD COLUMN service_municipality_code text,
  ADD COLUMN municipal_source_ref text,
  ADD CONSTRAINT fiscal_service_classifications_municipal_evidence_check CHECK (
    (service_municipality_code IS NULL AND municipal_source_ref IS NULL)
    OR (
      service_municipality_code IS NOT NULL AND service_municipality_code ~ '^[0-9]{7}$'
      AND municipal_source_ref IS NOT NULL AND btrim(municipal_source_ref) <> ''
      AND municipal_service_code IS NOT NULL AND btrim(municipal_service_code) <> ''
    )
  );

CREATE TABLE public.fiscal_charge_service_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  yard_id uuid NOT NULL,
  kind text NOT NULL,
  service_catalog_id uuid,
  classification_id uuid NOT NULL,
  CONSTRAINT fiscal_charge_service_links_kind_check CHECK (
    (service_catalog_id IS NULL AND kind IN ('ADDITIONAL', 'ADJUSTMENT'))
    OR (service_catalog_id IS NOT NULL AND kind IN ('REMOVAL', 'DAILY', 'ADDITIONAL'))
  ),
  CONSTRAINT fiscal_charge_service_links_tenant_yard_fkey
    FOREIGN KEY (tenant_id, yard_id) REFERENCES public.yards (tenant_id, id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT fiscal_charge_service_links_tenant_catalog_fkey
    FOREIGN KEY (tenant_id, service_catalog_id) REFERENCES public.service_catalog (tenant_id, id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT fiscal_charge_service_links_tenant_classification_fkey
    FOREIGN KEY (tenant_id, classification_id) REFERENCES public.fiscal_service_classifications (tenant_id, id) ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX fiscal_charge_service_links_catalog_key
  ON public.fiscal_charge_service_links (tenant_id, yard_id, kind, service_catalog_id)
  WHERE service_catalog_id IS NOT NULL;
CREATE UNIQUE INDEX fiscal_charge_service_links_manual_key
  ON public.fiscal_charge_service_links (tenant_id, yard_id, kind)
  WHERE service_catalog_id IS NULL;
CREATE INDEX fiscal_charge_service_links_classification_idx
  ON public.fiscal_charge_service_links (tenant_id, classification_id);
CREATE INDEX fiscal_charge_service_links_service_idx
  ON public.fiscal_charge_service_links (tenant_id, service_catalog_id);

ALTER TABLE public.fiscal_charge_service_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_charge_service_links FORCE ROW LEVEL SECURITY;
CREATE POLICY fiscal_charge_service_links_tenant_isolation ON public.fiscal_charge_service_links
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
