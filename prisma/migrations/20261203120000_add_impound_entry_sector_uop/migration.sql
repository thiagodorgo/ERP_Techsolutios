-- B-LEG-M12-12 — setor/filial e UOP da entrada manual. SOMENTE ADITIVO (nenhuma coluna removida/alterada).
BEGIN;

ALTER TABLE "impound_processes"
  ADD COLUMN "branch_id" UUID,
  ADD COLUMN "uop_id" UUID;

ALTER TABLE "impound_processes"
  ADD CONSTRAINT "impound_processes_tenant_id_branch_id_fkey"
  FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "impound_processes"
  ADD CONSTRAINT "impound_processes_tenant_id_uop_id_fkey"
  FOREIGN KEY ("tenant_id", "uop_id") REFERENCES "branches"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "impound_processes_tenant_id_branch_id_idx"
  ON "impound_processes"("tenant_id", "branch_id");

CREATE INDEX "impound_processes_tenant_id_uop_id_idx"
  ON "impound_processes"("tenant_id", "uop_id");

COMMIT;
