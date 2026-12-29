BEGIN;

SET LOCAL lock_timeout = '10s';

-- F8 (alcance por grupo de pátios, B-CADASTROS-COMPLETOS): tipo YARD_GROUP em user_access_scopes.
-- Coluna nova, nula, com FK composta (tenant_id, yard_group_id) para yard_groups (RESTRICT).
ALTER TABLE "user_access_scopes" ADD COLUMN "yard_group_id" UUID;

-- A regra de linha única (uma dimensão por linha) ganha o ramo YARD_GROUP; a coluna nova é nula
-- nos cinco ramos antigos (nenhuma linha antiga muda) e o ramo novo exige só yard_group_id.
ALTER TABLE "user_access_scopes" DROP CONSTRAINT "user_access_scopes_exact_scope_check";

ALTER TABLE "user_access_scopes" ADD CONSTRAINT "user_access_scopes_exact_scope_check" CHECK (
  ("scope_type" = 'ORGANIZATION' AND "branch_id" IS NULL AND "yard_id" IS NULL AND "team_id" IS NULL AND "jurisdiction_profile_id" IS NULL AND "yard_group_id" IS NULL)
  OR ("scope_type" = 'BRANCH' AND "branch_id" IS NOT NULL AND "yard_id" IS NULL AND "team_id" IS NULL AND "jurisdiction_profile_id" IS NULL AND "yard_group_id" IS NULL)
  OR ("scope_type" = 'YARD' AND "branch_id" IS NULL AND "yard_id" IS NOT NULL AND "team_id" IS NULL AND "jurisdiction_profile_id" IS NULL AND "yard_group_id" IS NULL)
  OR ("scope_type" = 'TEAM' AND "branch_id" IS NULL AND "yard_id" IS NULL AND "team_id" IS NOT NULL AND "jurisdiction_profile_id" IS NULL AND "yard_group_id" IS NULL)
  OR ("scope_type" = 'AUTHORITY' AND "branch_id" IS NULL AND "yard_id" IS NULL AND "team_id" IS NULL AND "jurisdiction_profile_id" IS NOT NULL AND "yard_group_id" IS NULL)
  OR ("scope_type" = 'YARD_GROUP' AND "branch_id" IS NULL AND "yard_id" IS NULL AND "team_id" IS NULL AND "jurisdiction_profile_id" IS NULL AND "yard_group_id" IS NOT NULL)
);

-- Índice único parcial por pessoa e grupo (mesmo padrão dos demais tipos) + índice de leitura pela FK.
CREATE UNIQUE INDEX "user_access_scopes_yard_group_key" ON "user_access_scopes"("tenant_id", "user_id", "yard_group_id") WHERE "scope_type" = 'YARD_GROUP';
CREATE INDEX "user_access_scopes_tenant_yard_group_idx" ON "user_access_scopes"("tenant_id", "yard_group_id");

ALTER TABLE "user_access_scopes" ADD CONSTRAINT "user_access_scopes_yard_group_fkey" FOREIGN KEY ("tenant_id", "yard_group_id") REFERENCES "yard_groups"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;