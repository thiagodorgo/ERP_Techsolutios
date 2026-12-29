BEGIN;

-- As linhas existentes não têm histórico suficiente para identificar uma escolha.
-- NULL preserva esses modelos. FALSE é o ponto de partida das novas linhas.
ALTER TABLE "branches" ADD COLUMN "term_template_user_selected" BOOLEAN;
ALTER TABLE "branches" ALTER COLUMN "term_template_user_selected" SET DEFAULT FALSE;

ALTER TABLE "yards" ADD COLUMN "term_template_user_selected" BOOLEAN;
ALTER TABLE "yards" ALTER COLUMN "term_template_user_selected" SET DEFAULT FALSE;

COMMIT;
