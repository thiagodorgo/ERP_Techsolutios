-- B-LEG-M14-05 — corrige o domínio de `period_state` do arquivo histórico: o importador grava
-- `historical` (período já encerrado no sistema antigo), que faltava no CHECK (open, closed,
-- undetermined). Sentença única e aditiva; não reescreve a migração de origem.
ALTER TABLE "historical_records"
  DROP CONSTRAINT "historical_records_period_state_chk",
  ADD CONSTRAINT "historical_records_period_state_chk"
    CHECK ("period_state" IN ('open', 'closed', 'undetermined', 'historical'));
