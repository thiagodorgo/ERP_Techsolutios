-- B-CADASTROS-COMPLETOS (F3) — grupo de pátios (cadastro NOVO).
-- Tabela nova `yard_groups` com RLS FORÇADA (isolamento por organização) e nome único entre os grupos
-- ATIVOS (índice parcial). `yards.yard_group_id` nasce NULL (pátio antigo segue sem grupo; cadastro novo
-- passa a exigir) com chave composta tenant-first e índice de leitura por grupo. Sem rota de apagar:
-- desativação lógica (active=false). TOCTOU do desativar: PATCH faz FOR UPDATE no grupo + contagem de
-- pátios ativos em SEGUNDO comando; a criação do pátio lê o grupo FOR SHARE.
-- Volta (mesma transação), nesta ordem:
--   DROP INDEX "yards_tenant_id_yard_group_id_idx";
--   ALTER TABLE "yards" DROP CONSTRAINT "yards_tenant_id_yard_group_id_fkey";
--   ALTER TABLE "yards" DROP COLUMN "yard_group_id";
--   DROP TABLE "yard_groups";
BEGIN;
SET LOCAL lock_timeout = '10s';
CREATE TABLE "yard_groups" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "created_by" UUID,
  "updated_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "yard_groups_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "yard_groups_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "yard_groups_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "yard_groups_tenant_id_idx" ON "yard_groups" ("tenant_id");
CREATE INDEX "yard_groups_tenant_id_name_idx" ON "yard_groups" ("tenant_id", "name");
CREATE UNIQUE INDEX "yard_groups_tenant_id_name_active_key" ON "yard_groups" ("tenant_id", "name") WHERE "active";
ALTER TABLE "yard_groups" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "yard_groups" FORCE ROW LEVEL SECURITY;
CREATE POLICY "yard_groups_tenant_isolation" ON "yard_groups" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER TABLE "yards" ADD COLUMN "yard_group_id" UUID;
ALTER TABLE "yards" ADD CONSTRAINT "yards_tenant_id_yard_group_id_fkey"
  FOREIGN KEY ("tenant_id", "yard_group_id") REFERENCES "yard_groups"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "yards_tenant_id_yard_group_id_idx" ON "yards" ("tenant_id", "yard_group_id");
COMMIT;