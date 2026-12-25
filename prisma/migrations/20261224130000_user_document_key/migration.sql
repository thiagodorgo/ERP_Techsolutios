-- B-USUARIOS-POR-PATIO F2 (D-DONO-2312-DADO-PESSOAL-48-HORAS): o CPF do cadastro NOVO da pessoa.
-- Nao existe lugar que ja guardasse o CPF do usuario-pessoa (o model User nao tem Party nem person_id; `parties`
-- guarda document_type/document_key mas e outro modulo, sem vinculo com usuarios), entao a coluna nasce aqui.
-- Nullable por construcao: cadastros antigos e o primeiro administrador criado pelo console de provisionamento
-- nascem sem CPF. O CPF nunca sai em lista/opcoes/detalhe/auditoria — so o store grava, nenhuma leitura projeta.
-- Rollback (runbook): ALTER TABLE "users" DROP COLUMN "document_key";
BEGIN;

ALTER TABLE "users" ADD COLUMN "document_key" TEXT;

COMMIT;
