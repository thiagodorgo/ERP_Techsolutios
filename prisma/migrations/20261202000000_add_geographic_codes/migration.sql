-- B-LEG-M12-01 — catalogo geografico (GeographicCode) + servico de CEP. Migracao aditiva e idempotente.
-- Linha global (tenant_id NULL) = catalogo IBGE (leitura ampla, escrita so platform_admin); linha com
-- tenant_id = cidade atendida da organizacao. RLS: globais legiveis por todos; do tenant, so o proprio.
-- Nenhum dado real (nome de municipio, UF) e carregado aqui; a carga e do importador (testes usam dados sinteticos).
-- Rollback manual (destrutivo, nunca automatico): DROP TABLE geographic_codes somente sem carga e com autorizacao.

BEGIN;

CREATE TABLE "geographic_codes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID,
    "kind" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "uf" TEXT,
    "version" TEXT NOT NULL,
    "is_attended" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "geographic_codes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "geographic_codes_kind_chk" CHECK ("kind" IN ('MUNICIPIO', 'UF')),
    CONSTRAINT "geographic_codes_code_chk" CHECK (
      ("kind" = 'MUNICIPIO' AND "code" ~ '^[0-9]{7}$') OR
      ("kind" = 'UF' AND "code" ~ '^[0-9]{2}$')
    ),
    CONSTRAINT "geographic_codes_uf_chk" CHECK ("uf" IS NULL OR "uf" ~ '^[A-Z]{2}$'),
    CONSTRAINT "geographic_codes_name_chk" CHECK (char_length(btrim("name")) BETWEEN 1 AND 160),
    CONSTRAINT "geographic_codes_version_chk" CHECK (char_length(btrim("version")) BETWEEN 1 AND 64),
    CONSTRAINT "geographic_codes_attended_chk" CHECK ("is_attended" = false OR "tenant_id" IS NOT NULL)
);

CREATE UNIQUE INDEX "geographic_codes_tenant_kind_code_version_key"
  ON "geographic_codes"("tenant_id", "kind", "code", "version");
CREATE UNIQUE INDEX "geographic_codes_global_catalog_key"
  ON "geographic_codes"("kind", "code", "version") WHERE tenant_id IS NULL;
CREATE INDEX "geographic_codes_tenant_id_kind_idx"
  ON "geographic_codes"("tenant_id", "kind");
CREATE INDEX "geographic_codes_kind_uf_name_idx"
  ON "geographic_codes"("kind", "uf", "name");

ALTER TABLE "geographic_codes"
  ADD CONSTRAINT "geographic_codes_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "geographic_codes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "geographic_codes" FORCE ROW LEVEL SECURITY;
CREATE POLICY "geographic_codes_read" ON "geographic_codes" FOR SELECT
  USING (tenant_id IS NULL OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
CREATE POLICY "geographic_codes_tenant_insert" ON "geographic_codes" FOR INSERT
  WITH CHECK (tenant_id IS NULL OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
CREATE POLICY "geographic_codes_tenant_update" ON "geographic_codes" FOR UPDATE
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

INSERT INTO permissions (key, description)
VALUES
  ('geographic:read', 'Consultar municipios, UF e cidades atendidas do catalogo geografico.'),
  ('geographic:manage', 'Gerir cidades atendidas da organizacao e, na plataforma, o catalogo IBGE.'),
  ('screen:registry.cities', 'Acessar a tela de Cadastros > Cidades.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'geographic:read'
   AND r.key IN ('tenant_admin', 'manager', 'field_dispatcher', 'technician', 'viewer',
                 'operator', 'finance', 'inventory', 'field_technician', 'auditor', 'support')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'geographic:manage'
   AND r.key = 'tenant_admin'
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- A tela nasceu depois do catálogo de telas do M11-03; reaplica a mesma política de concessão
-- para a chave nova, pois produção executa migrate deploy sem seed.
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'screen:registry.cities'
   AND r.tenant_id IS NULL
   AND r.key IN (
     'super_admin', 'platform_admin', 'tenant_admin',
     'legacy_consultation', 'legacy_management_consultation', 'legacy_yard_operator',
     'legacy_release_operator', 'legacy_yard_supervisor', 'legacy_unit_manager',
     'legacy_unit_authority_manager', 'legacy_finance'
   )
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
