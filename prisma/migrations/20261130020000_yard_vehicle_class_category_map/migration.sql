-- B-LEG-M12-06 — lista única de vaga/entrada: o domínio fixo do bloco é MOTORCYCLE|CAR|TRUCK
-- (+ ANY = "qualquer veículo" no yard). O app-code legado HEAVY deixa de existir; esta migração
-- ADITIVA DE DADOS converte HEAVY → TRUCK em áreas e vagas existentes e preserva ANY e os demais.
-- Sem mudança de schema (as colunas continuam TEXT validadas na APP).
--
-- Rollback (manual, aproximado — não distingue TRUCK nativo de HEAVY convertido):
--   UPDATE "yard_areas" SET "vehicle_class" = 'HEAVY' WHERE "vehicle_class" = 'TRUCK';
--   UPDATE "yard_spots" SET "vehicle_class" = 'HEAVY' WHERE "vehicle_class" = 'TRUCK';

BEGIN;

-- FAIL-CLOSED sob FORCE RLS: a conversão precisa enxergar TODAS as organizações. `row_security=off`
-- não concede bypass; para um papel NOSUPERUSER/NOBYPASSRLS ele faz o Postgres RECUSAR a consulta
-- afetada por política, em vez de filtrar tudo e concluir com `UPDATE 0`. Assim o deploy para sem
-- alterar dados até ser executado pelo papel de migração com visibilidade global.
SET LOCAL row_security = off;

UPDATE "yard_areas" SET "vehicle_class" = 'TRUCK' WHERE "vehicle_class" = 'HEAVY';
UPDATE "yard_spots" SET "vehicle_class" = 'TRUCK' WHERE "vehicle_class" = 'HEAVY';

COMMIT;
