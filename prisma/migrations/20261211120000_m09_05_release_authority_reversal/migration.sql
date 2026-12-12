-- B-LEG-M09-05 — revogação do ato de liberação da autoridade (TABELA NOVA append-only).
-- Conserva release_authority_decisions intacta; o ato APPROVED original permanece byte-idêntico.
-- Rollback (runbook): DROP TABLE IF EXISTS "release_authority_reversals" CASCADE;
-- (a tabela é nova e só este bloco a escreve; nenhum objeto existente é alterado.)
BEGIN;

CREATE TABLE "release_authority_reversals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "release_id" UUID NOT NULL,
    "reverses_decision_id" UUID NOT NULL,
    "decision" TEXT NOT NULL DEFAULT 'REVOKED',
    "actor_credential_id" UUID,
    "actor_user_id" UUID,
    "reason" TEXT NOT NULL,
    "reference" TEXT,
    "decided_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "release_authority_reversals_pkey" PRIMARY KEY ("id")
);

-- Índices tenant-first (padrão da irmã release_authority_decisions).
CREATE UNIQUE INDEX "release_authority_reversals_tenant_id_id_key" ON "release_authority_reversals"("tenant_id", "id");
CREATE UNIQUE INDEX "release_authority_reversals_tenant_id_reverses_decision_id_key" ON "release_authority_reversals"("tenant_id", "reverses_decision_id");
CREATE INDEX "release_authority_reversals_tenant_id_release_id_idx" ON "release_authority_reversals"("tenant_id", "release_id");
CREATE INDEX "release_authority_reversals_tenant_id_actor_credential_id_idx" ON "release_authority_reversals"("tenant_id", "actor_credential_id");
CREATE INDEX "release_authority_reversals_tenant_id_actor_user_id_idx" ON "release_authority_reversals"("tenant_id", "actor_user_id");

-- FKs compostas tenant-first RESTRICT + 1 FK simples (tenant). Nada cascateia.
ALTER TABLE "release_authority_reversals" ADD CONSTRAINT "release_authority_reversals_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "release_authority_reversals" ADD CONSTRAINT "release_authority_reversals_tenant_id_release_id_fkey"
  FOREIGN KEY ("tenant_id", "release_id") REFERENCES "impound_releases"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "release_authority_reversals" ADD CONSTRAINT "release_authority_reversals_tenant_id_reverses_decision_id_fkey"
  FOREIGN KEY ("tenant_id", "reverses_decision_id") REFERENCES "release_authority_decisions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "release_authority_reversals" ADD CONSTRAINT "release_authority_reversals_tenant_id_actor_credential_id_fkey"
  FOREIGN KEY ("tenant_id", "actor_credential_id") REFERENCES "authority_credentials"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "release_authority_reversals" ADD CONSTRAINT "release_authority_reversals_tenant_id_actor_user_id_fkey"
  FOREIGN KEY ("tenant_id", "actor_user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Domínio fechado: só REVOKED. Não reutilizar REJECT como revogação é estrutural.
ALTER TABLE "release_authority_reversals"
  ADD CONSTRAINT "release_authority_reversals_decision_chk" CHECK ("decision" IN ('REVOKED'));
-- Forma exclusiva: exatamente um autor (credencial OU usuário).
ALTER TABLE "release_authority_reversals"
  ADD CONSTRAINT "release_authority_reversals_actor_shape_chk" CHECK (("actor_credential_id" IS NULL) <> ("actor_user_id" IS NULL));
-- Motivo obrigatório, sem valor só-espaços.
ALTER TABLE "release_authority_reversals"
  ADD CONSTRAINT "release_authority_reversals_reason_present_chk" CHECK (btrim("reason") <> '');

-- Trigger append-only (espelha release_authority_decisions_block_mutation).
CREATE OR REPLACE FUNCTION release_authority_reversals_block_mutation() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'release_authority_reversals is append-only: % is forbidden. The reversal is a formal act and cannot be edited or removed.', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "release_authority_reversals_block_mutation"
  BEFORE UPDATE OR DELETE ON "release_authority_reversals"
  FOR EACH ROW EXECUTE FUNCTION release_authority_reversals_block_mutation();

-- RLS (clona a irmã). Toda escrita/leitura da aplicação passa por withTenantRls.
ALTER TABLE "release_authority_reversals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "release_authority_reversals" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "release_authority_reversals_tenant_isolation" ON "release_authority_reversals";
CREATE POLICY "release_authority_reversals_tenant_isolation" ON "release_authority_reversals"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;