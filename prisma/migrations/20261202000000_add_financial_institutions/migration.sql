-- B-LEG-M12-07 — financeira/credor do veículo financiado. Tabela NOVA e aditiva, tenant-first.
-- `tenant_id` é NULL para o catálogo global futuro (leitura ampla; escrita só por organização). RLS
-- ENABLE + FORCE: lê o global (NULL) e o próprio tenant; escreve somente o próprio tenant.
-- Unicidade de nome SEM diferenciar caixa é ATÔMICA: índice único sobre lower(name) com COALESCE do
-- tenant_id (o catálogo global NULL cai numa chave fixa). O precheck em APP dá o 409 amigável; o índice
-- fecha a corrida de duas escritas concorrentes com grafias que diferem só em caixa.
-- Vínculo ao processo: `impound_processes.financial_institution_id` com FK composta (tenant_id, id) — a
-- financeira do processo é SEMPRE da mesma organização (a FK é o isolamento DB; a APP valida antes).
-- Rollback manual (destrutivo, nunca automático): DROP TABLE "financial_institutions"; somente sem carga.

BEGIN;

CREATE TABLE "financial_institutions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID,
    "name" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "aliases" JSONB,
    "created_by" UUID,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "financial_institutions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "financial_institutions_name_chk" CHECK (char_length(btrim("name")) BETWEEN 1 AND 160),
    CONSTRAINT "financial_institutions_aliases_object_chk" CHECK ("aliases" IS NULL OR jsonb_typeof("aliases") = 'array')
);

CREATE UNIQUE INDEX "financial_institutions_tenant_id_id_key"
  ON "financial_institutions"("tenant_id", "id");
CREATE UNIQUE INDEX "financial_institutions_tenant_id_name_key"
  ON "financial_institutions"(COALESCE("tenant_id", '00000000-0000-0000-0000-000000000000'::uuid), lower("name"));
CREATE INDEX "financial_institutions_tenant_id_is_active_idx"
  ON "financial_institutions"("tenant_id", "is_active");
CREATE INDEX "financial_institutions_tenant_id_created_at_idx"
  ON "financial_institutions"("tenant_id", "created_at");

ALTER TABLE "financial_institutions"
  ADD CONSTRAINT "financial_institutions_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "financial_institutions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "financial_institutions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "financial_institutions_tenant_isolation" ON "financial_institutions"
  USING (tenant_id IS NULL OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "impound_processes" ADD COLUMN "financial_institution_id" UUID;

ALTER TABLE "impound_processes"
  ADD CONSTRAINT "impound_processes_financial_institution_id_fkey"
  FOREIGN KEY ("tenant_id", "financial_institution_id")
  REFERENCES "financial_institutions"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "impound_processes_tenant_id_financial_institution_id_idx"
  ON "impound_processes"("tenant_id", "financial_institution_id");

INSERT INTO permissions (key, description) VALUES
  ('financial_institutions:read', 'Consultar o cadastro de financeiras da própria organização.'),
  ('financial_institutions:manage', 'Criar, editar e inativar financeiras da própria organização.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE
   (p.key = 'financial_institutions:read' AND r.key IN ('tenant_admin', 'manager', 'operator', 'field_dispatcher', 'technician', 'viewer', 'auditor', 'field_technician')) OR
   (p.key = 'financial_institutions:manage' AND r.key IN ('tenant_admin', 'manager', 'operator', 'field_dispatcher'))
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
