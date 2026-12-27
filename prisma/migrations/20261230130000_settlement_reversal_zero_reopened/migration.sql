-- B-LEG-M03-08b: o estorno da quitação de processo arrematado ou encerrado é só do Financeiro e não reabre cobrança;
-- a contagem gravada nesse caso é 0. Nenhuma linha existente é alterada; valor negativo segue recusado.
BEGIN;

ALTER TABLE "impound_settlement_reversals" DROP CONSTRAINT "impound_settlement_reversals_count_chk";
ALTER TABLE "impound_settlement_reversals" ADD CONSTRAINT "impound_settlement_reversals_count_chk" CHECK ("reopened_charge_count" >= 0);

COMMIT;

-- ROLLBACK. SÓ FUNCIONA enquanto nenhum estorno tiver sido gravado com contagem 0: depois disso o CHECK antigo falha, e a
-- volta é por correção para a frente. Rodar dentro de BEGIN/COMMIT; em produção, decisão do dono:
-- ALTER TABLE "impound_settlement_reversals" DROP CONSTRAINT "impound_settlement_reversals_count_chk";
-- ALTER TABLE "impound_settlement_reversals" ADD CONSTRAINT "impound_settlement_reversals_count_chk" CHECK ("reopened_charge_count" > 0);
