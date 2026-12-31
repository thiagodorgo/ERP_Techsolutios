-- Unidade de Órgãos e unidades escolhida na abertura do processo (campo UOP). SOMENTE ADITIVA: coluna nova e opcional.
-- "uop_id" (UOP do cadastro de Filiais) não é alterada nem preenchida; os processos antigos seguem lidos por ela.
BEGIN;

ALTER TABLE "impound_processes"
  ADD COLUMN "authority_unit_id" UUID;

ALTER TABLE "impound_processes"
  ADD CONSTRAINT "impound_processes_tenant_id_authority_unit_id_fkey"
  FOREIGN KEY ("tenant_id", "authority_unit_id") REFERENCES "authority_units"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "impound_processes_tenant_id_authority_unit_id_idx"
  ON "impound_processes"("tenant_id", "authority_unit_id");

COMMIT;

-- ROLLBACK (perde a unidade escolhida nos processos abertos depois desta migração)
-- DROP INDEX "impound_processes_tenant_id_authority_unit_id_idx";
-- ALTER TABLE "impound_processes" DROP CONSTRAINT "impound_processes_tenant_id_authority_unit_id_fkey";
-- ALTER TABLE "impound_processes" DROP COLUMN "authority_unit_id";
