-- B-AUTORIZACAO-INTERNA-DESFAZER — desfazer uma autorizacao de saida dada POR DENTRO (sem apagar a historia).
-- Tabela NOVA append-only: guarda a copia da autorizacao desfeita (quem autorizou, quando, numero, nota, documento e o
-- motivo de mesma pessoa) mais quem desfez, quando e por que. A liberacao volta a IN_PROGRESS com os seis campos vazios;
-- a prova continua aqui e na cadeia de custodia (evento RELEASE_APPROVAL_UNDONE).
-- Nao altera nenhuma tabela nem linha existente; nenhuma concessao. As composicoes sao tenant-first e restritivas:
-- o documento de uma autorizacao desfeita nao some do banco e ninguem apaga nem edita a historia.
-- Rollback (runbook; so com a tabela vazia):
--   DROP TABLE IF EXISTS "release_internal_approval_undos" CASCADE;
--   DROP FUNCTION IF EXISTS release_internal_approval_undos_block_mutation();
BEGIN;

CREATE TABLE "release_internal_approval_undos" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "release_id" UUID NOT NULL,
    "approved_by" UUID,
    "approved_at" TIMESTAMPTZ(6) NOT NULL,
    "authority_reference" TEXT,
    "authority_note" TEXT,
    "document_id" UUID,
    "same_person_reason" TEXT,
    "undone_by" UUID NOT NULL,
    "undone_at" TIMESTAMPTZ(6) NOT NULL,
    "reason" TEXT NOT NULL,
    "client_action_id" UUID NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "release_internal_approval_undos_pkey" PRIMARY KEY ("id")
);

-- Indices tenant-first. Os dois unicos compostos ja cobrem a busca por liberacao e por quem desfez.
CREATE UNIQUE INDEX "release_internal_approval_undos_tenant_id_id_key" ON "release_internal_approval_undos"("tenant_id", "id");
CREATE UNIQUE INDEX "release_internal_approval_undos_release_approved_at_key" ON "release_internal_approval_undos"("tenant_id", "release_id", "approved_at");
CREATE UNIQUE INDEX "release_internal_approval_undos_undone_by_action_key" ON "release_internal_approval_undos"("tenant_id", "undone_by", "client_action_id");
CREATE INDEX "release_internal_approval_undos_tenant_id_document_id_idx" ON "release_internal_approval_undos"("tenant_id", "document_id");
CREATE INDEX "release_internal_approval_undos_tenant_id_approved_by_idx" ON "release_internal_approval_undos"("tenant_id", "approved_by");

-- FKs compostas tenant-first RESTRICT + 1 FK simples (tenant). Nada cascateia.
ALTER TABLE "release_internal_approval_undos" ADD CONSTRAINT "release_internal_approval_undos_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "release_internal_approval_undos" ADD CONSTRAINT "release_internal_approval_undos_tenant_id_release_id_fkey"
  FOREIGN KEY ("tenant_id", "release_id") REFERENCES "impound_releases"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "release_internal_approval_undos" ADD CONSTRAINT "release_internal_approval_undos_tenant_id_approved_by_fkey"
  FOREIGN KEY ("tenant_id", "approved_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "release_internal_approval_undos" ADD CONSTRAINT "release_internal_approval_undos_tenant_id_document_id_fkey"
  FOREIGN KEY ("tenant_id", "document_id") REFERENCES "attachments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "release_internal_approval_undos" ADD CONSTRAINT "release_internal_approval_undos_tenant_id_undone_by_fkey"
  FOREIGN KEY ("tenant_id", "undone_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Motivo obrigatorio, sem valor so-espacos.
ALTER TABLE "release_internal_approval_undos"
  ADD CONSTRAINT "release_internal_approval_undos_reason_present_chk" CHECK (btrim("reason") <> '');

-- Trigger append-only (espelha release_authority_reversals_block_mutation).
CREATE OR REPLACE FUNCTION release_internal_approval_undos_block_mutation() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'release_internal_approval_undos is append-only: % is forbidden. The undo is a formal act and cannot be edited or removed.', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "release_internal_approval_undos_block_mutation"
  BEFORE UPDATE OR DELETE ON release_internal_approval_undos
  FOR EACH ROW EXECUTE FUNCTION release_internal_approval_undos_block_mutation();

-- RLS (clona a irma). Toda escrita/leitura da aplicacao passa por withTenantRls.
ALTER TABLE "release_internal_approval_undos" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "release_internal_approval_undos" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "release_internal_approval_undos_tenant_isolation" ON "release_internal_approval_undos";
CREATE POLICY "release_internal_approval_undos_tenant_isolation" ON "release_internal_approval_undos"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;