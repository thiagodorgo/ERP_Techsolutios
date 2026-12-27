-- Lançamento de nota fiscal externa. Migração aditiva com volta manual ao final.
BEGIN;

CREATE TABLE "fiscal_manual_documents" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "yard_id" UUID NOT NULL,
  "document_type" TEXT NOT NULL,
  "document_number" TEXT NOT NULL,
  "issue_date" DATE NOT NULL,
  "access_key" TEXT,
  "document_url" TEXT,
  "notes" TEXT,
  "justification" TEXT NOT NULL,
  "origin" TEXT NOT NULL DEFAULT 'MANUAL',
  "status" TEXT NOT NULL DEFAULT 'REGISTERED',
  "void_reason" TEXT,
  "voided_at" TIMESTAMPTZ(6),
  "voided_by" UUID,
  "void_client_action_id" TEXT,
  "actor_id" UUID NOT NULL,
  "client_action_id" TEXT NOT NULL,
  "payload_digest" TEXT NOT NULL,
  "created_by" UUID NOT NULL,
  "updated_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "fiscal_manual_documents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fiscal_manual_documents_type_chk" CHECK ("document_type" IN ('NFSE', 'CTE')),
  CONSTRAINT "fiscal_manual_documents_number_chk" CHECK (char_length("document_number") BETWEEN 1 AND 20),
  CONSTRAINT "fiscal_manual_documents_date_chk" CHECK ("issue_date" >= DATE '2000-01-01'),
  CONSTRAINT "fiscal_manual_documents_access_key_chk" CHECK ("access_key" IS NULL OR "access_key" ~ '^[0-9]{44}$'),
  CONSTRAINT "fiscal_manual_documents_url_chk" CHECK ("document_url" IS NULL OR ("document_url" ~ '^https://' AND char_length("document_url") <= 2048)),
  CONSTRAINT "fiscal_manual_documents_notes_chk" CHECK (char_length("notes") <= 200),
  CONSTRAINT "fiscal_manual_documents_justification_chk" CHECK (char_length(btrim("justification")) BETWEEN 10 AND 500),
  CONSTRAINT "fiscal_manual_documents_key_or_url_chk" CHECK (num_nonnulls("access_key", "document_url") = 1),
  CONSTRAINT "fiscal_manual_documents_origin_chk" CHECK ("origin" = 'MANUAL'),
  CONSTRAINT "fiscal_manual_documents_status_chk" CHECK ("status" IN ('REGISTERED', 'VOIDED')),
  CONSTRAINT "fiscal_manual_documents_void_reason_chk" CHECK ("status" <> 'VOIDED' OR ("void_reason" IS NOT NULL AND char_length(btrim("void_reason")) BETWEEN 5 AND 200)),
  CONSTRAINT "fiscal_manual_documents_void_state_chk" CHECK (
    ("status" = 'REGISTERED' AND num_nonnulls("voided_at", "voided_by", "void_reason", "void_client_action_id") = 0)
    OR
    ("status" = 'VOIDED' AND num_nonnulls("voided_at", "voided_by", "void_reason", "void_client_action_id") = 4)
  ),
  CONSTRAINT "fiscal_manual_documents_tenant_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "fiscal_manual_documents_process_fkey" FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "fiscal_manual_documents_yard_fkey" FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "fiscal_manual_documents_tenant_id_id_key" ON "fiscal_manual_documents"("tenant_id", "id");
CREATE UNIQUE INDEX "fiscal_manual_documents_tenant_actor_action_key" ON "fiscal_manual_documents"("tenant_id", "actor_id", "client_action_id");
CREATE UNIQUE INDEX "fiscal_manual_documents_active_access_key" ON "fiscal_manual_documents"("tenant_id", "access_key")
  WHERE "access_key" IS NOT NULL AND "status" = 'REGISTERED';
CREATE UNIQUE INDEX "fiscal_manual_documents_active_number" ON "fiscal_manual_documents"("tenant_id", "process_id", "document_type", "document_number", "issue_date")
  WHERE "status" = 'REGISTERED';
CREATE INDEX "fiscal_manual_documents_tenant_process_created_idx" ON "fiscal_manual_documents"("tenant_id", "process_id", "created_at");

ALTER TABLE "fiscal_manual_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_manual_documents" FORCE ROW LEVEL SECURITY;
CREATE POLICY "fiscal_manual_documents_tenant_isolation" ON "fiscal_manual_documents"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
CREATE POLICY "fiscal_manual_documents_retain" ON "fiscal_manual_documents" AS RESTRICTIVE FOR DELETE USING (false);

-- O provisionador concede DML por privilégio padrão e aceita nome de runtime configurável.
-- Remova DELETE dos papéis que o herdaram na criação desta tabela, independentemente do nome.
DO $revoke$
DECLARE granted_role record;
BEGIN
  REVOKE DELETE ON TABLE "fiscal_manual_documents" FROM PUBLIC;
  FOR granted_role IN
    SELECT DISTINCT r.rolname
    FROM pg_class c
    CROSS JOIN LATERAL aclexplode(c.relacl) a
    JOIN pg_roles r ON r.oid = a.grantee
    WHERE c.oid = 'fiscal_manual_documents'::regclass AND a.privilege_type = 'DELETE' AND a.grantee <> c.relowner
  LOOP
    EXECUTE format('REVOKE DELETE ON TABLE "fiscal_manual_documents" FROM %I', granted_role.rolname);
  END LOOP;
END;
$revoke$;

COMMIT;

-- down (manual, somente em banco descartável sem registros reais):
--   DROP TABLE IF EXISTS "fiscal_manual_documents";
--   DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270104100000_fiscal_manual_documents';
