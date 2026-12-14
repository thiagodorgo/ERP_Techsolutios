-- B-LEG-M13-02 — provisiona as telas dos relatorios de movimentacao de processos e de remocoes/guarda no deploy.
-- A operacao e aditiva e idempotente; o backend continua sendo a autoridade de autorizacao.
-- So as permissoes de TELA (classificacao), na distribuicao aprovada no §4.2 (Q5=A: sem finance/legacy_finance).

BEGIN;

INSERT INTO permissions (key, description)
VALUES ('screen:reports.processMovements', 'Tela Relatorios - Entrada e Saida de veiculos.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO permissions (key, description)
VALUES ('screen:reports.removals', 'Tela Relatorios - Remocoes e Guarda de veiculos.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN (
    'super_admin', 'platform_admin', 'tenant_admin',
    'manager', 'operator', 'auditor',
    'legacy_consultation', 'legacy_management_consultation',
    'legacy_yard_operator', 'legacy_yard_supervisor', 'legacy_unit_manager',
    'legacy_unit_authority_manager', 'legacy_release_operator'
  )
  AND p.key IN ('screen:reports.processMovements', 'screen:reports.removals')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;