-- F2b/Y5 (B-DEPLOY-ACESSOS-INICIAIS, CA-19) — autoria de plataforma na concessão individual de permissão.
-- `created_by`/`updated_by` passam a aceitar vazio; entram `created_by_platform`/`updated_by_platform`,
-- que apontam para `users(id)` por FK SIMPLES (o admin de plataforma não pertence à organização da
-- concessão, ao passo que as FKs compostas tenant-first dos autores de organização continuam como estão).
-- CHECK de exatamente um autor em cada par (XOR). Só acréscimo: nenhum dado existente muda — toda linha
-- atual tem os dois autores de organização preenchidos e os novos campos nascem nulos, satisfazendo o XOR.
-- Concessões permanentes já aprovadas (prazo nulo de work_orders:create e mobile:tow:intake, regra de
-- 20261231100000) coexistem sem reescrita histórica: a regra genérica de cronologia
-- `user_permission_grants_validity_check` NÃO é tocada aqui, e quais permissões aceitam ficar sem prazo
-- continua sendo validação no serviço. A liberação de Frota pela plataforma vale até revogação
-- (D-DONO-2212-RODADA-8-ACESSOS, item 1 — "Até eu tirar"); revogar é o único fim.
-- Volta atrás (controle explícito de rollback; NÃO roda sozinho — o Prisma só aplica para frente):
-- concessões criadas no NOVO formato (autoria de plataforma) não têm autor de organização, e o formato
-- antigo exige created_by/updated_by NOT NULL; por isso a volta as remove explicitamente antes de
-- restaurar as colunas — sem reatribuição inventada. As concessões anteriores (formato de organização,
-- inclusive as permanentes de prazo nulo) são preservadas intactas.
-- A volta também remove concessões antigas que receberam autoria de plataforma na atualização.
--   BEGIN;
--   DELETE FROM "user_permission_grants" WHERE "created_by" IS NULL OR "updated_by" IS NULL OR "created_by_platform" IS NOT NULL OR "updated_by_platform" IS NOT NULL;
--   ALTER TABLE "user_permission_grants" DROP CONSTRAINT "user_permission_grants_created_author_check";
--   ALTER TABLE "user_permission_grants" DROP CONSTRAINT "user_permission_grants_updated_author_check";
--   ALTER TABLE "user_permission_grants" DROP CONSTRAINT "user_permission_grants_created_by_platform_fkey";
--   ALTER TABLE "user_permission_grants" DROP CONSTRAINT "user_permission_grants_updated_by_platform_fkey";
--   ALTER TABLE "user_permission_grants" DROP COLUMN "created_by_platform";
--   ALTER TABLE "user_permission_grants" DROP COLUMN "updated_by_platform";
--   ALTER TABLE "user_permission_grants" ALTER COLUMN "created_by" SET NOT NULL;
--   ALTER TABLE "user_permission_grants" ALTER COLUMN "updated_by" SET NOT NULL;
--   COMMIT;
BEGIN;
ALTER TABLE "user_permission_grants" ALTER COLUMN "created_by" DROP NOT NULL;
ALTER TABLE "user_permission_grants" ALTER COLUMN "updated_by" DROP NOT NULL;
ALTER TABLE "user_permission_grants" ADD COLUMN "created_by_platform" UUID;
ALTER TABLE "user_permission_grants" ADD COLUMN "updated_by_platform" UUID;
ALTER TABLE "user_permission_grants" ADD CONSTRAINT "user_permission_grants_created_by_platform_fkey" FOREIGN KEY ("created_by_platform") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "user_permission_grants" ADD CONSTRAINT "user_permission_grants_updated_by_platform_fkey" FOREIGN KEY ("updated_by_platform") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "user_permission_grants" ADD CONSTRAINT "user_permission_grants_created_author_check" CHECK (("created_by" IS NULL) <> ("created_by_platform" IS NULL));
ALTER TABLE "user_permission_grants" ADD CONSTRAINT "user_permission_grants_updated_author_check" CHECK (("updated_by" IS NULL) <> ("updated_by_platform" IS NULL));
COMMIT;
