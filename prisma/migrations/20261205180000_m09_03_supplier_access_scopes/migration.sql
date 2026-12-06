-- B-LEG-M09-03a-v (D-DONO-0512-Q-M09-03-VINCULO-B) — vínculo cadastral explícito do prestador com
-- filial, pátio e perfil de jurisdição. Aditiva: tabela nova, sem backfill, sem tocar migrações
-- antigas. Cadastro legado nasce sem vínculo e fica invisível ao interno restrito (decisão B).
BEGIN;

CREATE TABLE "supplier_access_scopes" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "supplier_id" UUID NOT NULL,
  "scope_type" TEXT NOT NULL,
  "branch_id" UUID,
  "yard_id" UUID,
  "jurisdiction_profile_id" UUID,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_by" UUID NOT NULL,
  "updated_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "supplier_access_scopes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "supplier_access_scopes_exact_scope_check" CHECK (
    (scope_type = 'BRANCH' AND branch_id IS NOT NULL AND yard_id IS NULL AND jurisdiction_profile_id IS NULL)
    OR (scope_type = 'YARD' AND branch_id IS NULL AND yard_id IS NOT NULL AND jurisdiction_profile_id IS NULL)
    OR (scope_type = 'AUTHORITY' AND branch_id IS NULL AND yard_id IS NULL AND jurisdiction_profile_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX "supplier_access_scopes_tenant_id_id_key" ON "supplier_access_scopes"("tenant_id", "id");
CREATE UNIQUE INDEX "supplier_access_scopes_branch_key" ON "supplier_access_scopes"("tenant_id", "supplier_id", "branch_id") WHERE scope_type = 'BRANCH';
CREATE UNIQUE INDEX "supplier_access_scopes_yard_key" ON "supplier_access_scopes"("tenant_id", "supplier_id", "yard_id") WHERE scope_type = 'YARD';
CREATE UNIQUE INDEX "supplier_access_scopes_authority_key" ON "supplier_access_scopes"("tenant_id", "supplier_id", "jurisdiction_profile_id") WHERE scope_type = 'AUTHORITY';
CREATE INDEX "supplier_access_scopes_tenant_supplier_active_idx" ON "supplier_access_scopes"("tenant_id", "supplier_id", "is_active");
CREATE INDEX "supplier_access_scopes_tenant_branch_idx" ON "supplier_access_scopes"("tenant_id", "branch_id", "is_active", "supplier_id");
CREATE INDEX "supplier_access_scopes_tenant_yard_idx" ON "supplier_access_scopes"("tenant_id", "yard_id", "is_active", "supplier_id");
CREATE INDEX "supplier_access_scopes_tenant_authority_idx" ON "supplier_access_scopes"("tenant_id", "jurisdiction_profile_id", "is_active", "supplier_id");

ALTER TABLE "supplier_access_scopes" ADD CONSTRAINT "supplier_access_scopes_tenant_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "supplier_access_scopes" ADD CONSTRAINT "supplier_access_scopes_supplier_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "supplier_access_scopes" ADD CONSTRAINT "supplier_access_scopes_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "supplier_access_scopes" ADD CONSTRAINT "supplier_access_scopes_yard_fkey" FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "supplier_access_scopes" ADD CONSTRAINT "supplier_access_scopes_authority_fkey" FOREIGN KEY ("tenant_id", "jurisdiction_profile_id") REFERENCES "jurisdiction_profiles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "supplier_access_scopes" ADD CONSTRAINT "supplier_access_scopes_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "supplier_access_scopes" ADD CONSTRAINT "supplier_access_scopes_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "supplier_access_scopes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "supplier_access_scopes" FORCE ROW LEVEL SECURITY;
CREATE POLICY "supplier_access_scopes_tenant_isolation" ON "supplier_access_scopes"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;

-- Rollback (COMENTADO; nunca roda no deploy). Só para banco descartável sem dado de negócio ou
-- restauração previamente autorizada; nunca automático em produção, nunca CASCADE:
-- BEGIN;
-- DROP TABLE supplier_access_scopes;
-- COMMIT;
