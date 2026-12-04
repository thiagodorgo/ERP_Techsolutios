-- B-LEG-M07-01/A03 — fonte canônica da configuração fiscal de grupo.
-- Tabela global de roteamento: só ids; regras e credenciais continuam tenant-scoped sob FORCE RLS.

BEGIN;

CREATE TABLE "economic_group_fiscal_sources" (
  "group_id" UUID NOT NULL,
  "source_tenant_id" UUID NOT NULL,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "economic_group_fiscal_sources_pkey" PRIMARY KEY ("group_id")
);

CREATE INDEX "economic_group_fiscal_sources_source_tenant_id_idx"
  ON "economic_group_fiscal_sources"("source_tenant_id");

ALTER TABLE "economic_group_fiscal_sources"
  ADD CONSTRAINT "economic_group_fiscal_sources_group_id_fkey"
  FOREIGN KEY ("group_id") REFERENCES "economic_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "economic_group_fiscal_sources"
  ADD CONSTRAINT "economic_group_fiscal_sources_source_tenant_id_fkey"
  FOREIGN KEY ("source_tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

DO $$
BEGIN
  IF EXISTS (
    SELECT economic_group_id
    FROM (
      SELECT economic_group_id, tenant_id FROM fiscal_tax_rules WHERE scope_type = 'GROUP'
      UNION
      SELECT economic_group_id, tenant_id FROM tenant_fiscal_settings WHERE scope_type = 'GROUP'
    ) existing
    WHERE economic_group_id IS NOT NULL
    GROUP BY economic_group_id
    HAVING count(DISTINCT tenant_id) > 1
  ) THEN
    RAISE EXCEPTION 'ambiguous existing fiscal source for economic group';
  END IF;

  INSERT INTO "economic_group_fiscal_sources" ("group_id", "source_tenant_id")
  SELECT economic_group_id, min(tenant_id::text)::uuid
  FROM (
    SELECT economic_group_id, tenant_id FROM fiscal_tax_rules WHERE scope_type = 'GROUP'
    UNION
    SELECT economic_group_id, tenant_id FROM tenant_fiscal_settings WHERE scope_type = 'GROUP'
  ) existing
  WHERE economic_group_id IS NOT NULL
  GROUP BY economic_group_id
  ON CONFLICT ("group_id") DO NOTHING;
END $$;

COMMIT;
