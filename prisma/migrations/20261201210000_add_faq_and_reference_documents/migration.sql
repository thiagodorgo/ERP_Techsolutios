-- B-LEG-M12-10 — Dúvidas (FAQ) vivas e Manuais como documentos estáticos do acervo (decisão 4 = C).
-- Migração aditiva: cria faq_items e reference_documents. Nenhuma tabela existente muda e nenhum dado real
-- é carregado neste bloco (a carga de origem roda com o M14/LegacyRecordMap). tenant_id NULL = item GLOBAL
-- (visível a todas as organizações); RLS ENABLE + FORCE com política "global OU organização corrente".
-- Rollback (destrutivo, nunca automático): DROP TABLE IF EXISTS "reference_documents"; DROP TABLE IF EXISTS "faq_items";

BEGIN;

CREATE TABLE "faq_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID,
    "topic" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "answer" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "faq_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "faq_items_topic_chk" CHECK (char_length(btrim("topic")) BETWEEN 1 AND 120),
    CONSTRAINT "faq_items_subject_chk" CHECK (char_length(btrim("subject")) BETWEEN 1 AND 200),
    CONSTRAINT "faq_items_answer_chk" CHECK (char_length(btrim("answer")) BETWEEN 1 AND 20000)
);

CREATE UNIQUE INDEX "faq_items_tenant_id_id_key" ON "faq_items"("tenant_id", "id");
CREATE INDEX "faq_items_tenant_id_is_active_idx" ON "faq_items"("tenant_id", "is_active");
CREATE INDEX "faq_items_tenant_id_topic_idx" ON "faq_items"("tenant_id", "topic");

CREATE TABLE "reference_documents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID,
    "title" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "document_date" TIMESTAMPTZ(6),
    "archive_ref" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "reference_documents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "reference_documents_title_chk" CHECK (char_length(btrim("title")) BETWEEN 1 AND 200),
    CONSTRAINT "reference_documents_version_chk" CHECK (char_length(btrim("version")) BETWEEN 1 AND 40),
    CONSTRAINT "reference_documents_archive_ref_chk" CHECK (char_length(btrim("archive_ref")) BETWEEN 1 AND 500)
);

CREATE UNIQUE INDEX "reference_documents_tenant_id_id_key" ON "reference_documents"("tenant_id", "id");
CREATE UNIQUE INDEX "reference_documents_tenant_id_archive_ref_key" ON "reference_documents"("tenant_id", "archive_ref");
CREATE INDEX "reference_documents_tenant_id_is_active_idx" ON "reference_documents"("tenant_id", "is_active");

ALTER TABLE "faq_items"
  ADD CONSTRAINT "faq_items_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "reference_documents"
  ADD CONSTRAINT "reference_documents_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "faq_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "faq_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY "faq_items_tenant_isolation" ON "faq_items"
  USING ("tenant_id" IS NULL OR "tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" IS NULL OR "tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "reference_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "reference_documents" FORCE ROW LEVEL SECURITY;
CREATE POLICY "reference_documents_tenant_isolation" ON "reference_documents"
  USING ("tenant_id" IS NULL OR "tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" IS NULL OR "tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

-- B-LEG-M12-10 — RBAC: as 4 permissoes novas chegam ao banco por MIGRACAO (producao roda so
-- prisma migrate deploy, sem seed). faq:read + as duas screen:* vao para TODOS os papeis com
-- linha em banco; faq:manage vai para super_admin, tenant_admin e manager (gestao + admins).
-- Idempotente (ON CONFLICT DO NOTHING nos dois passos). platform_admin e pseudo-papel de
-- plataforma e nao tem linha em roles.
INSERT INTO permissions (key, description)
VALUES
  ('faq:read', 'Consultar duvidas e manuais da organizacao.'),
  ('faq:manage', 'Criar, editar e arquivar duvidas.'),
  ('screen:ajuda:duvidas', 'Tela de duvidas (ajuda).'),
  ('screen:ajuda:manuais', 'Tela de manuais (ajuda).')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key IN ('faq:read', 'screen:ajuda:duvidas', 'screen:ajuda:manuais')
   AND r.key IN ('super_admin', 'tenant_admin', 'manager', 'field_dispatcher', 'technician', 'viewer',
                 'operator', 'finance', 'inventory', 'field_technician', 'auditor', 'support',
                 'legacy_consultation', 'legacy_management_consultation', 'legacy_yard_operator',
                 'legacy_release_operator', 'legacy_yard_supervisor', 'legacy_unit_manager',
                 'legacy_unit_authority_manager', 'legacy_finance')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'faq:manage'
   AND r.key IN ('super_admin', 'tenant_admin', 'manager', 'legacy_unit_manager',
                 'legacy_unit_authority_manager')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
