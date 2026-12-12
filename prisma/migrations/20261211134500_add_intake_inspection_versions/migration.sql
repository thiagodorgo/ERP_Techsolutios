-- B-LEG-M02-10b — versões da vistoria de recepção (correção com motivo, sem sobrescrever a prova concluída).
--
-- O que já existia: impound_intake_inspections guarda UMA linha por processo, e o PUT
-- /impound-processes/:id/inspection fazia upsert nela, inclusive depois de a vistoria estar concluída. O
-- sistema antigo deixava o próprio app reenviar e sobrescrever; a diferença aprovada no ERP é preservar o
-- original, o motivo e o autor (D-MIG-PARIDADE-MINIMA; plano B-LEG-M02-10, §2 e §3).
--
-- Esta tabela é o HISTÓRICO da vistoria concluída. A versão 1 é o laudo como foi concluído (gravada na
-- primeira correção, a partir da projeção vigente, sem backfill); cada correção grava a versão seguinte com
-- motivo e autor e aponta a anterior. impound_intake_inspections continua sendo a projeção VIGENTE (a guarda
-- I3, o dossiê e a fila de conferência seguem lendo dela, sem mudança). Versão e projeção são gravadas na
-- MESMA transação, junto com o evento INSPECTION da cadeia de custódia.
--
-- O snapshot traz o laudo completo e as fotos por ID de anexo; nunca storage key, caminho, bucket, base64
-- ou bytes. Estrutura exclusivamente aditiva: nenhuma linha nem coluna existente é alterada.
--
-- ROLLBACK (descida da fatia 10b — apaga só o que ela criou; não toca dado anterior ao bloco):
-- DROP TRIGGER IF EXISTS "impound_intake_inspection_versions_block_mutation" ON "impound_intake_inspection_versions";
-- DROP FUNCTION IF EXISTS impound_intake_inspection_versions_block_mutation();
-- ALTER TABLE "impound_intake_inspection_versions" DROP CONSTRAINT IF EXISTS "impound_intake_inspection_versions_previous_fkey";
-- ALTER TABLE "impound_intake_inspection_versions" DROP CONSTRAINT IF EXISTS "impound_intake_inspection_versions_tenant_id_inspection_id_fkey";
-- ALTER TABLE "impound_intake_inspection_versions" DROP CONSTRAINT IF EXISTS "impound_intake_inspection_versions_tenant_id_process_id_fkey";
-- ALTER TABLE "impound_intake_inspection_versions" DROP CONSTRAINT IF EXISTS "impound_intake_inspection_versions_tenant_id_fkey";
-- DROP TABLE IF EXISTS "impound_intake_inspection_versions";

BEGIN;

CREATE TABLE "impound_intake_inspection_versions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "inspection_id" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "state" TEXT NOT NULL,
  "snapshot" JSONB NOT NULL,
  "reason" TEXT,
  "author_id" UUID,
  "previous_version_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "impound_intake_inspection_versions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "impound_intake_inspection_versions_version_chk" CHECK (version >= 1),
  -- A correção (versão maior que 1) sempre declara o motivo, com o mesmo teto da reabertura (5 a 500).
  CONSTRAINT "impound_intake_inspection_versions_reason_chk" CHECK (version = 1 OR (reason IS NOT NULL AND char_length(reason) BETWEEN 5 AND 500)),
  -- A correção sempre tem autor; a versão 1 herda o autor da conclusão, que pode faltar em linha antiga.
  CONSTRAINT "impound_intake_inspection_versions_author_chk" CHECK (version = 1 OR author_id IS NOT NULL),
  -- Só a versão 1 não tem anterior; toda correção aponta a versão que corrigiu.
  CONSTRAINT "impound_intake_inspection_versions_previous_chk" CHECK ((version = 1) = (previous_version_id IS NULL)),
  CONSTRAINT "impound_intake_inspection_versions_snapshot_chk" CHECK (jsonb_typeof(snapshot) = 'object')
);

-- Alvo tenant-first da auto-relação (versão anterior).
CREATE UNIQUE INDEX "impound_intake_inspection_versions_tenant_id_id_key" ON "impound_intake_inspection_versions"("tenant_id", "id");
-- Uma versão de cada número por processo: duas correções concorrentes não gravam a mesma versão.
CREATE UNIQUE INDEX "impound_intake_inspection_versions_tenant_process_version_key" ON "impound_intake_inspection_versions"("tenant_id", "process_id", "version");
CREATE INDEX "impound_intake_inspection_versions_tenant_id_inspection_id_idx" ON "impound_intake_inspection_versions"("tenant_id", "inspection_id");

ALTER TABLE "impound_intake_inspection_versions" ADD CONSTRAINT "impound_intake_inspection_versions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- tenant-first: a versão não atravessa organização, e nem o processo nem a vistoria somem por baixo dela.
ALTER TABLE "impound_intake_inspection_versions" ADD CONSTRAINT "impound_intake_inspection_versions_tenant_id_process_id_fkey" FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_intake_inspection_versions" ADD CONSTRAINT "impound_intake_inspection_versions_tenant_id_inspection_id_fkey" FOREIGN KEY ("tenant_id", "inspection_id") REFERENCES "impound_intake_inspections"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_intake_inspection_versions" ADD CONSTRAINT "impound_intake_inspection_versions_previous_fkey" FOREIGN KEY ("tenant_id", "previous_version_id") REFERENCES "impound_intake_inspection_versions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Versão gravada é prova: nunca muda nem some (molde checklist_reopen_actions).
CREATE OR REPLACE FUNCTION impound_intake_inspection_versions_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE='restrict_violation';
END;
$$;
CREATE TRIGGER "impound_intake_inspection_versions_block_mutation" BEFORE UPDATE OR DELETE ON "impound_intake_inspection_versions" FOR EACH ROW EXECUTE FUNCTION impound_intake_inspection_versions_block_mutation();

ALTER TABLE "impound_intake_inspection_versions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "impound_intake_inspection_versions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "impound_intake_inspection_versions_tenant_isolation" ON "impound_intake_inspection_versions" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
