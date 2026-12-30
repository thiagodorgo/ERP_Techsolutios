BEGIN;

ALTER TABLE "impound_manual_settlements"
  DROP CONSTRAINT "impound_manual_settlements_method_chk",
  ADD CONSTRAINT "impound_manual_settlements_method_chk"
    CHECK (
      "payment_method" IN ('cash', 'pix', 'boleto', 'card', 'transfer')
      OR ("payment_method" = 'counter_received' AND "origin" = 'counter')
    );

COMMIT;

-- Volta: devolve o CHECK EXATO criado por 20261207120000_m03_04_manual_settlement, sem a
-- referência à coluna origin — o rollback do balcão on-line derruba origin e, com o CHECK
-- novo no lugar, a recusa por método inválido some junto. Só se aplica sem atos counter_received.
-- ROLLBACK SQL
-- ALTER TABLE "impound_manual_settlements" DROP CONSTRAINT "impound_manual_settlements_method_chk";
-- ALTER TABLE "impound_manual_settlements" ADD CONSTRAINT "impound_manual_settlements_method_chk" CHECK ("payment_method" IN ('cash','pix','boleto','card','transfer'));
