BEGIN;
-- A verificação precisa enxergar todo o histórico, inclusive sob FORCE ROW LEVEL SECURITY.
SET LOCAL row_security = off;
ALTER TABLE "cheques" ADD COLUMN "is_sight" BOOLEAN;
DO $$
DECLARE
  duplicate_groups bigint;
BEGIN
  SELECT count(*) INTO duplicate_groups
  FROM (
    SELECT 1 FROM "cheques"
    GROUP BY tenant_id, account_id, cheque_number
    HAVING count(*) > 1
  ) AS duplicates;

  IF duplicate_groups = 0 THEN
    CREATE UNIQUE INDEX "cheques_account_number_key" ON "cheques" (tenant_id, account_id, cheque_number);
  ELSE
    -- O serviço reserva o número por conta até a equipe revisar as duplicatas históricas.
    CREATE INDEX "cheques_account_number_lookup_idx" ON "cheques" (tenant_id, account_id, cheque_number);
    RAISE NOTICE 'Cheques duplicados: % grupo(s); unicidade aplicada pelo serviço.', duplicate_groups;
  END IF;
END
$$;
COMMIT;
