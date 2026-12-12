-- B-LEG-M08-06 — registro de impressão dos documentos de saída (Autorização de Transporte, Termo do
-- Condutor, Termo da Oficina). Tabela nova, ADITIVA e append-only, SEM dado pessoal: só ids, o código
-- do papel, quem imprimiu e quando. Nenhuma sentença é CONCURRENTLY, então o arquivo é atômico inteiro.
-- O padrão de RLS/FORCE, da função de trigger e das FKs de três colunas é o medido em
-- prisma/migrations/20261202010000_add_parties_foundation/migration.sql.
BEGIN;

CREATE TABLE "process_document_prints" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "document_type" TEXT NOT NULL,
  "party_id" UUID NOT NULL,
  "party_role" TEXT,
  "party_role_id" UUID,
  "with_personal_data" BOOLEAN NOT NULL DEFAULT false,
  "printed_by" UUID NOT NULL,
  "printed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "process_document_prints_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "process_document_prints_type_chk"
    CHECK ("document_type" IN ('TRANSPORT_AUTHORIZATION','DRIVER_TERM','REPAIR_SHOP_TERM')),
  CONSTRAINT "process_document_prints_role_chk"
    CHECK ("party_role" IS NULL OR "party_role" IN ('DRIVER','REPAIR_SHOP_CONTACT','TRANSPORTER')),
  CONSTRAINT "process_document_prints_role_pair_chk"
    CHECK (("party_role" IS NULL) = ("party_role_id" IS NULL))
);

CREATE UNIQUE INDEX "process_document_prints_tenant_id_id_key" ON "process_document_prints"("tenant_id","id");
CREATE INDEX "process_document_prints_tenant_id_process_id_printed_at_idx" ON "process_document_prints"("tenant_id","process_id","printed_at");
CREATE INDEX "process_document_prints_tenant_id_party_id_idx" ON "process_document_prints"("tenant_id","party_id");
CREATE INDEX "process_document_prints_tenant_id_printed_by_printed_at_idx" ON "process_document_prints"("tenant_id","printed_by","printed_at");

ALTER TABLE "process_document_prints" ADD CONSTRAINT "process_document_prints_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "process_document_prints" ADD CONSTRAINT "process_document_prints_tenant_id_process_id_fkey" FOREIGN KEY ("tenant_id","process_id") REFERENCES "impound_processes"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "process_document_prints" ADD CONSTRAINT "process_document_prints_tenant_id_party_id_fkey" FOREIGN KEY ("tenant_id","party_id") REFERENCES "parties"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "process_document_prints" ADD CONSTRAINT "process_document_prints_tenant_id_party_role_id_fkey" FOREIGN KEY ("tenant_id","party_role_id") REFERENCES "process_party_roles"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION process_document_prints_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE='restrict_violation'; END; $$;
CREATE TRIGGER "process_document_prints_block_mutation" BEFORE UPDATE OR DELETE ON "process_document_prints" FOR EACH ROW EXECUTE FUNCTION process_document_prints_block_mutation();

DO $rls$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['process_document_prints'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
  END LOOP;
END $rls$;

COMMIT;
