\set ON_ERROR_STOP on
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
-- Se o papel só puder ver parte das linhas, a consulta falha em vez de retornar zero.
SET LOCAL row_security = off;

WITH duplicates AS (
  SELECT count(*) AS rows_in_group
  FROM commission_policies
  WHERE status <> 'archived'
  GROUP BY tenant_id, name
  HAVING count(*) > 1
)
SELECT 'commission_policies' AS table_name,
       count(*) AS duplicate_groups,
       COALESCE(sum(rows_in_group), 0) AS rows_in_duplicate_groups
FROM duplicates;

WITH duplicates AS (
  SELECT count(*) AS rows_in_group
  FROM payout_recipients
  WHERE status <> 'INACTIVE'
  GROUP BY tenant_id, yard_id, display_name
  HAVING count(*) > 1
)
SELECT 'payout_recipients' AS table_name,
       count(*) AS duplicate_groups,
       COALESCE(sum(rows_in_group), 0) AS rows_in_duplicate_groups
FROM duplicates;

COMMIT;
