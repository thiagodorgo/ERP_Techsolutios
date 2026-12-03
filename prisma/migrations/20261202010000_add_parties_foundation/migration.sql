-- B-LEG-M08-01 — fundação aditiva de pessoas, papéis por processo e auditoria LGPD.
BEGIN;

CREATE TABLE "parties" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "tenant_id" UUID NOT NULL,
  "kind" TEXT NOT NULL, "display_name" TEXT NOT NULL, "trade_name" TEXT,
  "document_type" TEXT NOT NULL, "document_key" TEXT, "document_country" TEXT,
  "identity_confidence" TEXT NOT NULL DEFAULT 'CONFIRMED', "canonical_party_id" UUID,
  "is_active" BOOLEAN NOT NULL DEFAULT true, "created_by" UUID, "updated_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(), "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "parties_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "parties_kind_chk" CHECK ("kind" IN ('PERSON','COMPANY')),
  CONSTRAINT "parties_document_type_chk" CHECK ("document_type" IN ('CPF','CNPJ','FOREIGN','NONE')),
  CONSTRAINT "parties_identity_confidence_chk" CHECK ("identity_confidence" IN ('CONFIRMED','PROVISIONAL','MERGED')),
  CONSTRAINT "parties_document_key_chk" CHECK (("document_type" = 'NONE' AND "document_key" IS NULL) OR ("document_type" <> 'NONE' AND "document_key" IS NOT NULL)),
  CONSTRAINT "parties_display_name_chk" CHECK (length(btrim("display_name")) > 0)
);
CREATE TABLE "party_documents" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "tenant_id" UUID NOT NULL, "party_id" UUID NOT NULL,
  "type" TEXT NOT NULL, "value" TEXT NOT NULL, "issuer" TEXT, "source" TEXT NOT NULL,
  "valid_from" TIMESTAMPTZ(6), "created_by" UUID, "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "party_documents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "party_documents_required_chk" CHECK (length(btrim("type")) > 0 AND length(btrim("value")) > 0 AND length(btrim("source")) > 0)
);
CREATE TABLE "party_contacts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "tenant_id" UUID NOT NULL, "party_id" UUID NOT NULL,
  "kind" TEXT NOT NULL, "source" TEXT NOT NULL, "street" TEXT, "number" TEXT, "complement" TEXT,
  "neighborhood" TEXT, "city" TEXT, "state" TEXT, "postal_code" TEXT, "ibge_code" TEXT,
  "phone" TEXT, "email" TEXT, "valid_from" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "valid_to" TIMESTAMPTZ(6), "is_current" BOOLEAN NOT NULL DEFAULT true,
  "created_by" UUID, "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "party_contacts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "party_contacts_kind_chk" CHECK ("kind" IN ('ADDRESS','PHONE','EMAIL')),
  CONSTRAINT "party_contacts_source_chk" CHECK (length(btrim("source")) > 0),
  CONSTRAINT "party_contacts_validity_chk" CHECK ("valid_to" IS NULL OR "valid_to" >= "valid_from"),
  CONSTRAINT "party_contacts_current_chk" CHECK (NOT "is_current" OR "valid_to" IS NULL),
  CONSTRAINT "party_contacts_postal_chk" CHECK ("postal_code" IS NULL OR "postal_code" ~ '^[0-9]{8}$'),
  CONSTRAINT "party_contacts_payload_chk" CHECK (("kind"='ADDRESS' AND "street" IS NOT NULL AND "city" IS NOT NULL AND "state" ~ '^[A-Z]{2}$') OR ("kind"='PHONE' AND "phone" IS NOT NULL) OR ("kind"='EMAIL' AND "email" IS NOT NULL))
);
CREATE TABLE "party_kinds" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "tenant_id" UUID NOT NULL, "party_id" UUID NOT NULL,
  "kind" TEXT NOT NULL, "since" TIMESTAMPTZ(6) NOT NULL DEFAULT now(), "created_by" UUID,
  CONSTRAINT "party_kinds_pkey" PRIMARY KEY ("id"), CONSTRAINT "party_kinds_kind_chk" CHECK (length(btrim("kind")) > 0)
);
CREATE TABLE "process_party_roles" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "tenant_id" UUID NOT NULL, "process_id" UUID NOT NULL,
  "party_id" UUID NOT NULL, "role" TEXT NOT NULL, "snapshot" JSONB NOT NULL, "source" TEXT NOT NULL,
  "effective_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(), "ended_at" TIMESTAMPTZ(6),
  "created_by" UUID, "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "process_party_roles_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "process_party_roles_role_chk" CHECK ("role" IN ('OWNER','BUYER','DRIVER','ATTORNEY','PAYER','RECIPIENT','REPAIR_SHOP_CONTACT','TRANSPORTER','AUCTION_WINNER')),
  CONSTRAINT "process_party_roles_source_chk" CHECK (length(btrim("source")) > 0),
  CONSTRAINT "process_party_roles_snapshot_chk" CHECK (jsonb_typeof("snapshot") = 'object')
);
CREATE TABLE "party_merge_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "tenant_id" UUID NOT NULL,
  "target_party_id" UUID NOT NULL, "merged_party_id" UUID NOT NULL, "action" TEXT NOT NULL,
  "reason" TEXT NOT NULL, "actor_id" UUID, "snapshot_before" JSONB NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(), CONSTRAINT "party_merge_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "party_merge_events_action_chk" CHECK ("action" IN ('MERGE','UNMERGE')),
  CONSTRAINT "party_merge_events_distinct_chk" CHECK ("target_party_id" <> "merged_party_id"),
  CONSTRAINT "party_merge_events_snapshot_chk" CHECK (jsonb_typeof("snapshot_before") = 'object')
);
CREATE TABLE "party_data_access_logs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "tenant_id" UUID NOT NULL, "party_id" UUID NOT NULL,
  "actor_id" UUID NOT NULL, "field_class" TEXT NOT NULL, "purpose" TEXT NOT NULL,
  "accessed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(), CONSTRAINT "party_data_access_logs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "party_data_access_logs_required_chk" CHECK (length(btrim("field_class")) > 0 AND length(btrim("purpose")) > 0)
);

CREATE UNIQUE INDEX "parties_tenant_id_id_key" ON "parties"("tenant_id","id");
CREATE UNIQUE INDEX "parties_tenant_id_document_type_document_key_key" ON "parties"("tenant_id","document_type","document_key");
CREATE INDEX "parties_tenant_id_display_name_idx" ON "parties"("tenant_id","display_name");
CREATE INDEX "parties_tenant_id_canonical_party_id_idx" ON "parties"("tenant_id","canonical_party_id");
CREATE UNIQUE INDEX "party_documents_tenant_id_id_key" ON "party_documents"("tenant_id","id");
CREATE UNIQUE INDEX "party_documents_tenant_id_party_id_type_value_key" ON "party_documents"("tenant_id","party_id","type","value");
CREATE INDEX "party_documents_tenant_id_value_idx" ON "party_documents"("tenant_id","value");
CREATE UNIQUE INDEX "party_contacts_tenant_id_id_key" ON "party_contacts"("tenant_id","id");
CREATE INDEX "party_contacts_tenant_id_party_id_kind_is_current_idx" ON "party_contacts"("tenant_id","party_id","kind","is_current");
CREATE UNIQUE INDEX "party_kinds_tenant_id_id_key" ON "party_kinds"("tenant_id","id");
CREATE UNIQUE INDEX "party_kinds_tenant_id_party_id_kind_key" ON "party_kinds"("tenant_id","party_id","kind");
CREATE INDEX "party_kinds_tenant_id_kind_idx" ON "party_kinds"("tenant_id","kind");
CREATE UNIQUE INDEX "process_party_roles_tenant_id_id_key" ON "process_party_roles"("tenant_id","id");
CREATE INDEX "process_party_roles_tenant_id_process_id_role_idx" ON "process_party_roles"("tenant_id","process_id","role");
CREATE INDEX "process_party_roles_tenant_id_party_id_idx" ON "process_party_roles"("tenant_id","party_id");
CREATE UNIQUE INDEX "party_merge_events_tenant_id_id_key" ON "party_merge_events"("tenant_id","id");
CREATE INDEX "party_merge_events_tenant_id_target_party_id_idx" ON "party_merge_events"("tenant_id","target_party_id");
CREATE INDEX "party_merge_events_tenant_id_merged_party_id_idx" ON "party_merge_events"("tenant_id","merged_party_id");
CREATE UNIQUE INDEX "party_data_access_logs_tenant_id_id_key" ON "party_data_access_logs"("tenant_id","id");
CREATE INDEX "party_data_access_logs_tenant_id_party_id_accessed_at_idx" ON "party_data_access_logs"("tenant_id","party_id","accessed_at");
CREATE INDEX "party_data_access_logs_tenant_id_actor_id_accessed_at_idx" ON "party_data_access_logs"("tenant_id","actor_id","accessed_at");

ALTER TABLE "parties" ADD CONSTRAINT "parties_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "parties" ADD CONSTRAINT "parties_tenant_id_canonical_party_id_fkey" FOREIGN KEY ("tenant_id","canonical_party_id") REFERENCES "parties"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "party_documents" ADD CONSTRAINT "party_documents_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "party_documents" ADD CONSTRAINT "party_documents_tenant_id_party_id_fkey" FOREIGN KEY ("tenant_id","party_id") REFERENCES "parties"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "party_contacts" ADD CONSTRAINT "party_contacts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "party_contacts" ADD CONSTRAINT "party_contacts_tenant_id_party_id_fkey" FOREIGN KEY ("tenant_id","party_id") REFERENCES "parties"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "party_kinds" ADD CONSTRAINT "party_kinds_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "party_kinds" ADD CONSTRAINT "party_kinds_tenant_id_party_id_fkey" FOREIGN KEY ("tenant_id","party_id") REFERENCES "parties"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "process_party_roles" ADD CONSTRAINT "process_party_roles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "process_party_roles" ADD CONSTRAINT "process_party_roles_tenant_id_process_id_fkey" FOREIGN KEY ("tenant_id","process_id") REFERENCES "impound_processes"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "process_party_roles" ADD CONSTRAINT "process_party_roles_tenant_id_party_id_fkey" FOREIGN KEY ("tenant_id","party_id") REFERENCES "parties"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "party_merge_events" ADD CONSTRAINT "party_merge_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "party_merge_events" ADD CONSTRAINT "party_merge_events_tenant_id_target_party_id_fkey" FOREIGN KEY ("tenant_id","target_party_id") REFERENCES "parties"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "party_merge_events" ADD CONSTRAINT "party_merge_events_tenant_id_merged_party_id_fkey" FOREIGN KEY ("tenant_id","merged_party_id") REFERENCES "parties"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "party_data_access_logs" ADD CONSTRAINT "party_data_access_logs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "party_data_access_logs" ADD CONSTRAINT "party_data_access_logs_tenant_id_party_id_fkey" FOREIGN KEY ("tenant_id","party_id") REFERENCES "parties"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION parties_append_only_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE='restrict_violation'; END; $$;
CREATE TRIGGER "party_merge_events_block_mutation" BEFORE UPDATE OR DELETE ON "party_merge_events" FOR EACH ROW EXECUTE FUNCTION parties_append_only_block_mutation();
CREATE TRIGGER "party_data_access_logs_block_mutation" BEFORE UPDATE OR DELETE ON "party_data_access_logs" FOR EACH ROW EXECUTE FUNCTION parties_append_only_block_mutation();
CREATE OR REPLACE FUNCTION process_party_roles_snapshot_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.snapshot IS DISTINCT FROM OLD.snapshot THEN RAISE EXCEPTION 'process party role snapshot is immutable' USING ERRCODE='restrict_violation'; END IF; RETURN NEW; END; $$;
CREATE TRIGGER "process_party_roles_snapshot_immutable" BEFORE UPDATE ON "process_party_roles" FOR EACH ROW EXECUTE FUNCTION process_party_roles_snapshot_immutable();

DO $rls$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['parties','party_documents','party_contacts','party_kinds','process_party_roles','party_merge_events','party_data_access_logs'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
  END LOOP;
END $rls$;

INSERT INTO permissions (key, description) VALUES
  ('parties:read','Consultar pessoas com dados pessoais mascarados'),
  ('parties:read_personal','Abrir dados pessoais completos com trilha de acesso'),
  ('parties:create','Cadastrar pessoa'),
  ('parties:update','Atualizar pessoa'),
  ('parties:merge','Fundir ou desfazer fusão de pessoas')
ON CONFLICT (key) DO NOTHING;
WITH grants(role_key, permission_key) AS (
  VALUES
  ('super_admin','parties:read'),('super_admin','parties:read_personal'),('super_admin','parties:create'),('super_admin','parties:update'),('super_admin','parties:merge'),
  ('platform_admin','parties:read'),('platform_admin','parties:read_personal'),('platform_admin','parties:create'),('platform_admin','parties:update'),('platform_admin','parties:merge'),
  ('tenant_admin','parties:read'),('tenant_admin','parties:read_personal'),('tenant_admin','parties:create'),('tenant_admin','parties:update'),('tenant_admin','parties:merge'),
  ('legacy_consultation','parties:read'),('legacy_management_consultation','parties:read'),
  ('legacy_yard_operator','parties:read'),('legacy_yard_operator','parties:read_personal'),('legacy_yard_operator','parties:create'),
  ('legacy_release_operator','parties:read'),('legacy_release_operator','parties:read_personal'),('legacy_release_operator','parties:create'),
  ('legacy_yard_supervisor','parties:read'),('legacy_yard_supervisor','parties:read_personal'),('legacy_yard_supervisor','parties:create'),('legacy_yard_supervisor','parties:update'),
  ('legacy_unit_manager','parties:read'),('legacy_unit_manager','parties:read_personal'),('legacy_unit_manager','parties:create'),('legacy_unit_manager','parties:update'),('legacy_unit_manager','parties:merge'),
  ('legacy_unit_authority_manager','parties:read'),('legacy_unit_authority_manager','parties:read_personal'),('legacy_unit_authority_manager','parties:create'),('legacy_unit_authority_manager','parties:update'),('legacy_unit_authority_manager','parties:merge'),
  ('legacy_finance','parties:read'),('legacy_finance','parties:read_personal'),('legacy_finance','parties:create'),
  ('legacy_complement_notify_presentations','parties:read'),('legacy_complement_notify_presentations','parties:read_personal'),('legacy_complement_notify_presentations','parties:update')
)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM grants g JOIN roles r ON r.key=g.role_key AND r.tenant_id IS NULL JOIN permissions p ON p.key=g.permission_key
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
