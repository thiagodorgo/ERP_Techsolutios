-- B-LEG-M10-03 (G-1/R4.4) — recibo durável da pré-entrada do guincho. Idempotência por organização + usuário +
-- client_action_id (a MESMA ação reenviada pelo MESMO usuário → já aplicada; o MESMO id com OUTRO payload → 409).
-- Tabela NOVA e aditiva: "tow_intake_action_receipts". Nenhuma tabela existente muda. Nenhuma concessão de
-- privilégio neste arquivo: o papel de execução recebe a tabela pelo privilégio padrão do migrador
-- (scripts/db-runtime-role.sh). Append-only via trigger (BEFORE UPDATE OR DELETE → restrict_violation).
-- RLS ENABLE + FORCE + política por organização, como o precedente mobile_evidences.
-- ROLLBACK: DROP TABLE IF EXISTS "tow_intake_action_receipts"; (trigger, política, índices, FKs e CHECKs caem junto).

BEGIN;

CREATE TABLE "tow_intake_action_receipts" (
    "tenant_id" UUID NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "client_action_id" TEXT NOT NULL,
    "payload_hash" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "tow_intake_action_receipts_pkey"
      PRIMARY KEY ("tenant_id", "actor_user_id", "client_action_id"),
    CONSTRAINT "tow_intake_action_receipts_payload_hash_chk"
      CHECK ("payload_hash" ~ '^[a-f0-9]{64}$'),
    CONSTRAINT "tow_intake_action_receipts_source_chk"
      CHECK ("source" = 'mobile_sync'),
    CONSTRAINT "tow_intake_action_receipts_client_action_id_chk"
      CHECK (char_length("client_action_id") BETWEEN 1 AND 255),
    CONSTRAINT "tow_intake_action_receipts_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "tow_intake_action_receipts_tenant_id_actor_user_id_fkey"
      FOREIGN KEY ("tenant_id", "actor_user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "tow_intake_action_receipts_tenant_id_idx"
  ON "tow_intake_action_receipts"("tenant_id");

CREATE OR REPLACE FUNCTION "tow_intake_action_receipts_immutable"() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $towintakeimmutable$
BEGIN
  RAISE EXCEPTION 'tow_intake_action_receipts is append-only' USING ERRCODE = 'restrict_violation';
END;
$towintakeimmutable$;

CREATE TRIGGER "tow_intake_action_receipts_immutable"
  BEFORE UPDATE OR DELETE ON "tow_intake_action_receipts"
  FOR EACH ROW EXECUTE FUNCTION "tow_intake_action_receipts_immutable"();

ALTER TABLE "tow_intake_action_receipts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tow_intake_action_receipts" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tow_intake_action_receipts_tenant_isolation" ON "tow_intake_action_receipts"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;