-- B-PROVEDORES-POR-PATIO · F3b: pedido de mudança da conta de pagamento de produção.
-- Migração aditiva: uma tabela nova. Nada existente é alterado.
BEGIN;

CREATE TABLE "provider_change_requests" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "operation" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "environment" TEXT NOT NULL,
  "connection_id" UUID,
  "yard_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
  "credential_kind" TEXT,
  "pending_ciphertext" BYTEA,
  "pending_iv" BYTEA,
  "pending_auth_tag" BYTEA,
  "pending_key_version" INTEGER,
  "value_mac" BYTEA,
  "value_mac_key_version" INTEGER,
  "expected_state" JSONB NOT NULL,
  "state_hash" TEXT NOT NULL,
  "request_digest" TEXT NOT NULL,
  "client_action_id" UUID NOT NULL,
  "reason" TEXT NOT NULL,
  "proposed_by" UUID NOT NULL,
  "proposed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "approval_basis" TEXT,
  "decided_by" UUID,
  "decided_at" TIMESTAMPTZ(6),
  "decision_reason" TEXT,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "provider_change_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "provider_change_requests_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "provider_change_requests_action_key" UNIQUE ("tenant_id", "proposed_by", "client_action_id"),
  CONSTRAINT "provider_change_requests_tenant_id_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "provider_change_requests_connection_fkey" FOREIGN KEY ("tenant_id", "connection_id", "kind", "environment")
    REFERENCES "provider_connections" ("tenant_id", "id", "kind", "environment") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "provider_change_requests_proposer_fkey" FOREIGN KEY ("tenant_id", "proposed_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "provider_change_requests_decider_fkey" FOREIGN KEY ("tenant_id", "decided_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "provider_change_requests_operation_ck" CHECK ("operation" IN
    ('activate_connection', 'set_default', 'rotate_credential', 'assign_yards', 'end_assignments')),
  CONSTRAINT "provider_change_requests_kind_ck" CHECK ("kind" = 'payment'),
  CONSTRAINT "provider_change_requests_environment_ck" CHECK ("environment" = 'production'),
  CONSTRAINT "provider_change_requests_status_ck" CHECK ("status" IN ('pending', 'applied', 'cancelled', 'expired', 'stale')),
  CONSTRAINT "provider_change_requests_basis_ck" CHECK ("approval_basis" IN ('second_user', 'group_manager')),
  CONSTRAINT "provider_change_requests_hash_ck" CHECK ("state_hash" ~ '^[0-9a-f]{64}$' AND "request_digest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "provider_change_requests_reason_ck" CHECK (char_length("reason") BETWEEN 10 AND 500),
  CONSTRAINT "provider_change_requests_connection_ck" CHECK ("operation" = 'end_assignments' OR "connection_id" IS NOT NULL),
  CONSTRAINT "provider_change_requests_yards_ck" CHECK (
    CASE WHEN "operation" IN ('assign_yards', 'end_assignments')
      THEN cardinality("yard_ids") BETWEEN 1 AND 200 AND array_position("yard_ids", NULL) IS NULL
      ELSE cardinality("yard_ids") = 0 END),
  CONSTRAINT "provider_change_requests_credential_ck" CHECK (
    CASE WHEN "operation" = 'rotate_credential'
      THEN "credential_kind" IS NOT NULL AND "credential_kind" IN ('api_token', 'webhook_secret')
      ELSE "credential_kind" IS NULL END),
  -- Quem pede não confirma; o gestor do grupo que aplica sozinho grava a própria base.
  CONSTRAINT "provider_change_requests_second_user_ck" CHECK ("approval_basis" IS DISTINCT FROM 'second_user' OR "decided_by" <> "proposed_by"),
  CONSTRAINT "provider_change_requests_group_manager_ck" CHECK ("approval_basis" IS DISTINCT FROM 'group_manager' OR "decided_by" = "proposed_by"),
  CONSTRAINT "provider_change_requests_applied_ck" CHECK (
    ("status" = 'applied') = ("approval_basis" IS NOT NULL)
    AND ("status" <> 'applied' OR ("decided_by" IS NOT NULL AND "decided_at" IS NOT NULL))),
  CONSTRAINT "provider_change_requests_window_ck" CHECK ("status" <> 'applied' OR "decided_at" < "expires_at"),
  CONSTRAINT "provider_change_requests_expiry_ck" CHECK ("expires_at" = "proposed_at" + interval '24 hours'),
  -- O valor novo da credencial só existe cifrado, e só enquanto o pedido está pendente.
  CONSTRAINT "provider_change_requests_pending_secret_ck" CHECK (
    ("pending_ciphertext" IS NOT NULL) = ("status" = 'pending' AND "operation" = 'rotate_credential')
    AND ("pending_ciphertext" IS NULL) = ("pending_iv" IS NULL)
    AND ("pending_ciphertext" IS NULL) = ("pending_auth_tag" IS NULL)
    AND ("pending_ciphertext" IS NULL) = ("pending_key_version" IS NULL)
    AND ("pending_ciphertext" IS NULL OR (octet_length("pending_iv") = 12 AND octet_length("pending_auth_tag") = 16))),
  CONSTRAINT "provider_change_requests_value_mac_ck" CHECK (
    ("operation" = 'rotate_credential') = ("value_mac" IS NOT NULL)
    AND ("value_mac" IS NULL OR octet_length("value_mac") = 32)
    AND ("value_mac" IS NULL) = ("value_mac_key_version" IS NULL))
);

-- Um pedido pendente por alvo. Atribuição de pátios fica de fora: dois lotes de pátios diferentes podem coexistir.
CREATE UNIQUE INDEX "provider_change_requests_one_pending_key" ON "provider_change_requests"
  ("tenant_id", "operation", "connection_id", (COALESCE("credential_kind", '')))
  WHERE "status" = 'pending' AND "connection_id" IS NOT NULL AND "operation" <> 'assign_yards';
CREATE INDEX "provider_change_requests_tenant_status_expiry_idx" ON "provider_change_requests" ("tenant_id", "status", "expires_at");

ALTER TABLE "provider_change_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "provider_change_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY "provider_change_requests_tenant_policy" ON "provider_change_requests"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;

-- Volta manual (apaga o registro dos pedidos): DROP TABLE "provider_change_requests";
