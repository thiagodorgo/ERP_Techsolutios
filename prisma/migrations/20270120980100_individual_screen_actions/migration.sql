BEGIN;

-- A política fica no registro existente: prazo e revogação atingem tela e ações juntos.
ALTER TABLE "user_permission_grants" ADD COLUMN "access_policy" JSONB;

COMMIT;
