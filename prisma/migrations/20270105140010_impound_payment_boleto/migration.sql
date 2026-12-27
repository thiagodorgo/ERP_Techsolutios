BEGIN;

ALTER TABLE "impound_payment_intents"
  DROP CONSTRAINT "impound_payment_intents_methods_chk",
  ADD CONSTRAINT "impound_payment_intents_methods_chk"
    CHECK ("methods" IS NOT NULL AND cardinality("methods") >= 1
      AND "methods" <@ ARRAY['pix', 'credit_card', 'debit_card', 'boleto']::TEXT[]),
  ADD COLUMN "boleto_line" TEXT,
  ADD COLUMN "boleto_url" TEXT;

COMMIT;

-- Volta: aplicar somente após resolver as intenções com boleto e preservar seus artefatos.
-- BEGIN;
-- ALTER TABLE "impound_payment_intents"
--   DROP CONSTRAINT "impound_payment_intents_methods_chk",
--   ADD CONSTRAINT "impound_payment_intents_methods_chk"
--     CHECK ("methods" IS NOT NULL AND cardinality("methods") >= 1
--       AND "methods" <@ ARRAY['pix', 'credit_card', 'debit_card']::TEXT[]),
--   DROP COLUMN "boleto_line",
--   DROP COLUMN "boleto_url";
-- COMMIT;
