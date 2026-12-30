BEGIN;

ALTER TABLE "impound_manual_settlements"
  DROP CONSTRAINT "impound_manual_settlements_method_chk",
  ADD CONSTRAINT "impound_manual_settlements_method_chk"
    CHECK (
      "payment_method" IN ('cash', 'pix', 'boleto', 'card', 'transfer')
      OR ("payment_method" = 'counter_received' AND "origin" = 'counter')
    );

COMMIT;
