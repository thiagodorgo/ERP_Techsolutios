-- A liberação individual pode valer até a revogação. Quais permissões aceitam ficar sem prazo é regra do serviço
-- (work_orders:create e mobile:tow:intake); as demais continuam exigindo validade. Nenhuma linha é alterada.
-- Rollback: recriar a restrição anterior exige antes encerrar as liberações sem prazo.
BEGIN;
ALTER TABLE "user_permission_grants" DROP CONSTRAINT "user_permission_grants_validity_check";
ALTER TABLE "user_permission_grants" ADD CONSTRAINT "user_permission_grants_validity_check" CHECK ("expires_at" IS NULL OR "expires_at" > "starts_at");
COMMIT;
