-- B-LEG-M10-01p — "pode lancar foto" por credencial do orgao (P-02 = A, D-DONO-0512-24-NA-RECOMENDACAO).
-- As credenciais que ja existem ficam com permissao (true): nada para no dia. Credencial nova nasce sem (false).
-- A coluna nasce com DEFAULT true, que preenche as linhas existentes sem UPDATE; na mesma transacao o DEFAULT
-- passa a false, que vale so para INSERT novo. A tabela ja e ENABLE+FORCE RLS (20260849000000); sem politica nova.
-- ROLLBACK (manual): ALTER TABLE "authority_credentials" DROP COLUMN "can_upload_photos";
BEGIN;
ALTER TABLE "authority_credentials" ADD COLUMN "can_upload_photos" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "authority_credentials" ALTER COLUMN "can_upload_photos" SET DEFAULT false;
COMMIT;