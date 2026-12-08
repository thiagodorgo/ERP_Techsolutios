-- B-LEG-M10-01a — canal do app do guincho e telas do app (D-MIG-PERMISSAO-POR-TELA; D-DONO-1611-APP-SO-GUINCHO).
-- Quatro chaves novas: mobile:tow:access (pode usar o app do guincho) e as tres telas do app.
-- So dado de catalogo (permissoes e vinculos de perfil). Sem DDL, sem tocar linha de organizacao.
-- Quem recebe: os administradores herdam o catalogo inteiro; os dois perfis de campo (field_technician,
-- technician) recebem as quatro. Nenhum perfil legacy_* recebe (o app e so do guincheiro).
--
-- ROLLBACK (manual):
--   DELETE FROM role_permissions rp USING permissions p
--     WHERE rp.permission_id = p.id
--       AND p.key IN ('mobile:tow:access','screen:mobile.workOrders','screen:mobile.towExecution','screen:mobile.towInspection');
--   DELETE FROM permissions
--     WHERE key IN ('mobile:tow:access','screen:mobile.workOrders','screen:mobile.towExecution','screen:mobile.towInspection');

BEGIN;

INSERT INTO permissions (key, description) VALUES
  ('mobile:tow:access', 'Usar o app do guincho'),
  ('screen:mobile.workOrders', 'Tela Minhas OS do app do guincho'),
  ('screen:mobile.towExecution', 'Tela de execucao do servico de guincho no app'),
  ('screen:mobile.towInspection', 'Tela de vistoria do guincho no app')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE r.tenant_id IS NULL
   AND p.key IN ('mobile:tow:access', 'screen:mobile.workOrders', 'screen:mobile.towExecution', 'screen:mobile.towInspection')
   AND r.key IN ('super_admin', 'platform_admin', 'tenant_admin', 'field_technician', 'technician')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;