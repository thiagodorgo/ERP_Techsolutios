BEGIN;

-- O backfill percorre a base inteira usando a conexão de migração. Se a conexão
-- estiver sujeita a RLS, o PostgreSQL recusa o backfill em vez de fazê-lo parcialmente.
SET LOCAL row_security = off;

ALTER TABLE fiscal_service_classifications
  ADD COLUMN all_branches boolean NOT NULL DEFAULT false,
  ADD COLUMN legacy_duplicate boolean NOT NULL DEFAULT false;
ALTER TABLE fiscal_tax_rules
  ADD COLUMN legacy_duplicate boolean NOT NULL DEFAULT false;

UPDATE fiscal_service_classifications
SET all_branches = true
WHERE branch_id IS NULL;

-- Um registro de cada código ocupa a chave única. Os demais continuam com seus
-- IDs, status e vínculos, marcados para revisão. Novas linhas entram no índice.
WITH ranked AS (
  SELECT id, row_number() OVER (PARTITION BY tenant_id, service_code ORDER BY created_at, id) AS position
  FROM fiscal_service_classifications
  WHERE status <> 'RETIRED'
)
UPDATE fiscal_service_classifications AS classification
SET legacy_duplicate = true
FROM ranked
WHERE classification.id = ranked.id AND ranked.position > 1;

WITH ranked AS (
  SELECT id, row_number() OVER (
    PARTITION BY tenant_id, tax_code, scope_type,
      CASE WHEN scope_type = 'GROUP' THEN economic_group_id ELSE yard_id END
    ORDER BY created_at, id
  ) AS position
  FROM fiscal_tax_rules
  WHERE status <> 'RETIRED'
)
UPDATE fiscal_tax_rules AS rule
SET legacy_duplicate = true
FROM ranked
WHERE rule.id = ranked.id AND ranked.position > 1;

CREATE UNIQUE INDEX fiscal_classification_code_open_uidx
  ON fiscal_service_classifications (tenant_id, service_code)
  WHERE status <> 'RETIRED' AND NOT legacy_duplicate;
CREATE UNIQUE INDEX fiscal_tax_rule_group_code_open_uidx
  ON fiscal_tax_rules (tenant_id, tax_code, economic_group_id)
  WHERE status <> 'RETIRED' AND NOT legacy_duplicate AND scope_type = 'GROUP';
CREATE UNIQUE INDEX fiscal_tax_rule_yard_code_open_uidx
  ON fiscal_tax_rules (tenant_id, tax_code, yard_id)
  WHERE status <> 'RETIRED' AND NOT legacy_duplicate AND scope_type = 'YARD';

COMMIT;
