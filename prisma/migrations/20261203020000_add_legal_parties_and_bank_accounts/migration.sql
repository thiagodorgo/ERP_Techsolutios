-- B-LEG-M08-07 — emitentes por Party, transportadores autorizados e conta de remessa em dupla confirmacao.
BEGIN;

ALTER TABLE "tenants" ADD COLUMN "legal_party_id" UUID;
ALTER TABLE "branches" ADD COLUMN "party_id" UUID;
ALTER TABLE "yards" ADD COLUMN "party_id" UUID;

CREATE INDEX "branches_tenant_id_party_id_idx" ON "branches"("tenant_id", "party_id");
CREATE INDEX "yards_tenant_id_party_id_idx" ON "yards"("tenant_id", "party_id");

ALTER TABLE "tenants" ADD CONSTRAINT "tenants_id_legal_party_id_fkey"
  FOREIGN KEY ("id", "legal_party_id") REFERENCES "parties"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "branches" ADD CONSTRAINT "branches_tenant_id_party_id_fkey"
  FOREIGN KEY ("tenant_id", "party_id") REFERENCES "parties"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "yards" ADD CONSTRAINT "yards_tenant_id_party_id_fkey"
  FOREIGN KEY ("tenant_id", "party_id") REFERENCES "parties"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "party_bank_accounts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "party_id" UUID NOT NULL,
  "bank_code" TEXT NOT NULL,
  "agency" TEXT NOT NULL,
  "agency_digit" TEXT NOT NULL,
  "account" TEXT NOT NULL,
  "account_digit" TEXT NOT NULL,
  "account_type" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING_CONFIRMATION',
  "proposed_by" UUID NOT NULL,
  "confirmed_by" UUID,
  "confirmed_at" TIMESTAMPTZ(6),
  "deactivated_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "party_bank_accounts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "party_bank_accounts_bank_code_chk" CHECK ("bank_code" ~ '^[0-9]{3}$'),
  CONSTRAINT "party_bank_accounts_agency_chk" CHECK ("agency" ~ '^[0-9]{1,5}$' AND "agency_digit" ~ '^[0-9]{1,2}$'),
  CONSTRAINT "party_bank_accounts_account_chk" CHECK ("account" ~ '^[0-9]{1,20}$' AND "account_digit" ~ '^[0-9]{1,2}$'),
  CONSTRAINT "party_bank_accounts_type_chk" CHECK ("account_type" IN ('CHECKING', 'SAVINGS', 'PAYMENT')),
  CONSTRAINT "party_bank_accounts_status_chk" CHECK ("status" IN ('PENDING_CONFIRMATION', 'CONFIRMED', 'INACTIVE')),
  CONSTRAINT "party_bank_accounts_confirmation_chk" CHECK (("status" = 'PENDING_CONFIRMATION' AND "confirmed_by" IS NULL AND "confirmed_at" IS NULL) OR ("status" IN ('CONFIRMED', 'INACTIVE') AND "confirmed_by" IS NOT NULL AND "confirmed_at" IS NOT NULL)),
  CONSTRAINT "party_bank_accounts_two_eyes_chk" CHECK ("confirmed_by" IS NULL OR "confirmed_by" <> "proposed_by"),
  CONSTRAINT "party_bank_accounts_deactivation_chk" CHECK (("status" = 'INACTIVE') = ("deactivated_at" IS NOT NULL))
);

CREATE TABLE "party_bank_account_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "bank_account_id" UUID NOT NULL,
  "action" TEXT NOT NULL,
  "from_status" TEXT,
  "to_status" TEXT NOT NULL,
  "actor_id" UUID NOT NULL,
  "reason" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "party_bank_account_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "party_bank_account_events_action_chk" CHECK ("action" IN ('CREATED', 'CONFIRMED', 'DEACTIVATED')),
  CONSTRAINT "party_bank_account_events_from_status_chk" CHECK ("from_status" IS NULL OR "from_status" IN ('PENDING_CONFIRMATION', 'CONFIRMED', 'INACTIVE')),
  CONSTRAINT "party_bank_account_events_to_status_chk" CHECK ("to_status" IN ('PENDING_CONFIRMATION', 'CONFIRMED', 'INACTIVE')),
  CONSTRAINT "party_bank_account_events_reason_chk" CHECK ("reason" IS NULL OR length(btrim("reason")) > 0)
);

CREATE UNIQUE INDEX "party_bank_accounts_tenant_id_id_key" ON "party_bank_accounts"("tenant_id", "id");
CREATE INDEX "party_bank_accounts_tenant_id_party_id_status_idx" ON "party_bank_accounts"("tenant_id", "party_id", "status");
CREATE UNIQUE INDEX "party_bank_accounts_one_confirmed_per_party_key" ON "party_bank_accounts"("tenant_id", "party_id") WHERE "status" = 'CONFIRMED';
CREATE UNIQUE INDEX "party_bank_account_events_tenant_id_id_key" ON "party_bank_account_events"("tenant_id", "id");
CREATE INDEX "party_bank_account_events_tenant_id_bank_account_id_created_at_idx" ON "party_bank_account_events"("tenant_id", "bank_account_id", "created_at");

ALTER TABLE "party_bank_accounts" ADD CONSTRAINT "party_bank_accounts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "party_bank_accounts" ADD CONSTRAINT "party_bank_accounts_tenant_id_party_id_fkey" FOREIGN KEY ("tenant_id", "party_id") REFERENCES "parties"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "party_bank_accounts" ADD CONSTRAINT "party_bank_accounts_tenant_id_proposed_by_fkey" FOREIGN KEY ("tenant_id", "proposed_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "party_bank_accounts" ADD CONSTRAINT "party_bank_accounts_tenant_id_confirmed_by_fkey" FOREIGN KEY ("tenant_id", "confirmed_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "party_bank_account_events" ADD CONSTRAINT "party_bank_account_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "party_bank_account_events" ADD CONSTRAINT "party_bank_account_events_tenant_id_bank_account_id_fkey" FOREIGN KEY ("tenant_id", "bank_account_id") REFERENCES "party_bank_accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "party_bank_account_events" ADD CONSTRAINT "party_bank_account_events_tenant_id_actor_id_fkey" FOREIGN KEY ("tenant_id", "actor_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TRIGGER "party_bank_account_events_block_mutation" BEFORE UPDATE OR DELETE ON "party_bank_account_events" FOR EACH ROW EXECUTE FUNCTION parties_append_only_block_mutation();

DO $rls$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['party_bank_accounts', 'party_bank_account_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)', table_name || '_tenant_isolation', table_name);
  END LOOP;
END $rls$;

INSERT INTO permissions (key, description) VALUES
  ('organization_legal:manage', 'Gerenciar pessoa juridica emitente da organizacao, filial ou patio'),
  ('parties:bank_account_manage', 'Cadastrar e confirmar conta de remessa com dupla aprovacao'),
  ('parties:screen_authorized_transporters', 'Acessar cadastro de transportadores autorizados')
ON CONFLICT (key) DO NOTHING;

WITH grants(role_key, permission_key) AS (
  VALUES
    ('super_admin', 'organization_legal:manage'),
    ('super_admin', 'parties:bank_account_manage'),
    ('super_admin', 'parties:screen_authorized_transporters'),
    ('platform_admin', 'organization_legal:manage'),
    ('platform_admin', 'parties:bank_account_manage'),
    ('platform_admin', 'parties:screen_authorized_transporters'),
    ('tenant_admin', 'organization_legal:manage'),
    ('tenant_admin', 'parties:bank_account_manage'),
    ('tenant_admin', 'parties:screen_authorized_transporters'),
    ('legacy_complement_transport_authorizations', 'parties:screen_authorized_transporters')
)
INSERT INTO role_permissions (role_id, permission_id)
SELECT roles.id, permissions.id
FROM grants
JOIN roles ON roles.key = grants.role_key AND roles.tenant_id IS NULL
JOIN permissions ON permissions.key = grants.permission_key
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
