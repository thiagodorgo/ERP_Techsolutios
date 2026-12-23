BEGIN;

ALTER TABLE "branches"
  ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'FILIAL',
  ADD COLUMN "parent_branch_id" UUID,
  ADD COLUMN "yard_id" UUID;

CREATE INDEX "branches_tenant_id_kind_status_idx"
  ON "branches"("tenant_id", "kind", "status");

CREATE INDEX "branches_tenant_id_parent_branch_id_idx"
  ON "branches"("tenant_id", "parent_branch_id");

CREATE INDEX "branches_tenant_id_yard_id_idx"
  ON "branches"("tenant_id", "yard_id");

ALTER TABLE "branches"
  ADD CONSTRAINT "branches_tenant_id_parent_branch_id_fkey"
  FOREIGN KEY ("tenant_id", "parent_branch_id")
  REFERENCES "branches"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "branches"
  ADD CONSTRAINT "branches_tenant_id_yard_id_fkey"
  FOREIGN KEY ("tenant_id", "yard_id")
  REFERENCES "yards"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
