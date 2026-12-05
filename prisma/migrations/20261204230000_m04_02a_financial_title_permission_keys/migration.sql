-- B-LEG-M04-02a — granularidade de permissão do Financeiro (decisão do dono, Q7 opção B).
-- Nove chaves novas: excluir título passa a ser chave PRÓPRIA e receber/pagar ganham chaves de lado.
-- Só dado de catálogo (permissões e vínculos de perfil). Sem DDL, sem tocar linha de organização.
-- Molde: 20261203123000_add_external_owner_lookup/migration.sql.

BEGIN;

INSERT INTO permissions (key, description) VALUES
  ('financial_titles:delete', 'Excluir conta a pagar ou a receber'),
  ('financial_receivables:read', 'Ver contas a receber'),
  ('financial_receivables:create', 'Lançar conta a receber'),
  ('financial_receivables:update', 'Editar conta a receber'),
  ('financial_receivables:delete', 'Excluir conta a receber'),
  ('financial_payables:read', 'Ver contas a pagar'),
  ('financial_payables:create', 'Lançar conta a pagar'),
  ('financial_payables:update', 'Editar conta a pagar'),
  ('financial_payables:delete', 'Excluir conta a pagar')
ON CONFLICT (key) DO NOTHING;

-- Quem recebe o quê (§3.1): administradores herdam o catálogo inteiro; o perfil Financeiro (novo e do
-- velho) recebe a chave GERAL de excluir; o complemento "Contas a pagar/receber — lançar títulos" NÃO
-- exclui. Nenhum perfil pronto carrega um lado sozinho — essa composição é do módulo de usuários (M11-07).
WITH legacy_grants(role_key, permission_key) AS (
  VALUES
    ('super_admin','financial_titles:delete'),
    ('platform_admin','financial_titles:delete'),
    ('tenant_admin','financial_titles:delete'),
    ('finance','financial_titles:delete'),
    ('legacy_finance','financial_titles:delete'),
    ('super_admin','financial_receivables:read'),
    ('platform_admin','financial_receivables:read'),
    ('tenant_admin','financial_receivables:read'),
    ('super_admin','financial_receivables:create'),
    ('platform_admin','financial_receivables:create'),
    ('tenant_admin','financial_receivables:create'),
    ('super_admin','financial_receivables:update'),
    ('platform_admin','financial_receivables:update'),
    ('tenant_admin','financial_receivables:update'),
    ('super_admin','financial_receivables:delete'),
    ('platform_admin','financial_receivables:delete'),
    ('tenant_admin','financial_receivables:delete'),
    ('super_admin','financial_payables:read'),
    ('platform_admin','financial_payables:read'),
    ('tenant_admin','financial_payables:read'),
    ('super_admin','financial_payables:create'),
    ('platform_admin','financial_payables:create'),
    ('tenant_admin','financial_payables:create'),
    ('super_admin','financial_payables:update'),
    ('platform_admin','financial_payables:update'),
    ('tenant_admin','financial_payables:update'),
    ('super_admin','financial_payables:delete'),
    ('platform_admin','financial_payables:delete'),
    ('tenant_admin','financial_payables:delete')
)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM legacy_grants g JOIN roles r ON r.key=g.role_key AND r.tenant_id IS NULL JOIN permissions p ON p.key=g.permission_key
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;

-- ROLLBACK (runbook de descida; NÃO executado pelo deploy — o drill aplica e confere):
--   DELETE FROM user_permission_grants WHERE permission_id IN (SELECT id FROM permissions WHERE key IN ('financial_titles:delete','financial_receivables:read','financial_receivables:create','financial_receivables:update','financial_receivables:delete','financial_payables:read','financial_payables:create','financial_payables:update','financial_payables:delete'));
--   DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE key IN ('financial_titles:delete','financial_receivables:read','financial_receivables:create','financial_receivables:update','financial_receivables:delete','financial_payables:read','financial_payables:create','financial_payables:update','financial_payables:delete'));
--   DELETE FROM permissions WHERE key IN ('financial_titles:delete','financial_receivables:read','financial_receivables:create','financial_receivables:update','financial_receivables:delete','financial_payables:read','financial_payables:create','financial_payables:update','financial_payables:delete');
