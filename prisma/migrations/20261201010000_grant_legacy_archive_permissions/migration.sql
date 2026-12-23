-- B-LEG-M14-03 — ativa somente as sete permissões do leitor já entregue e amplia o tipo fechado da
-- fila durável para a aprovação de exportação. Nenhuma chave futura de promoção/importação entra aqui.
BEGIN;

ALTER TABLE "operational_approvals"
  DROP CONSTRAINT "operational_approvals_entity_type_check";

ALTER TABLE "operational_approvals"
  ADD CONSTRAINT "operational_approvals_entity_type_check"
  CHECK ("entity_type" IN ('work_order', 'checklist_run', 'evidence', 'legacy_archive_export'));

INSERT INTO permissions (key, description) VALUES
  ('legacy_archive:read', 'Consultar o arquivo do sistema antigo da própria organização.'),
  ('legacy_archive:read_financial', 'Consultar o recorte financeiro e fiscal do arquivo do sistema antigo.'),
  ('legacy_archive:export', 'Solicitar e executar exportação aprovada do arquivo do sistema antigo.'),
  ('legacy_archive:read_yard', 'Consultar a tela de veículos e pátio do arquivo do sistema antigo.'),
  ('legacy_archive:read_people', 'Consultar a tela de pessoas e perfis do arquivo do sistema antigo.'),
  ('legacy_archive:read_access_log', 'Consultar a tela de acessos do arquivo do sistema antigo.'),
  ('legacy_archive:read_media', 'Consultar metadados e arquivos verificados do acervo antigo.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE
   (p.key = 'legacy_archive:read' AND r.key IN ('tenant_admin', 'manager', 'operator', 'finance', 'auditor')) OR
   (p.key = 'legacy_archive:read_financial' AND r.key IN ('tenant_admin', 'manager', 'finance', 'auditor')) OR
   (p.key = 'legacy_archive:export' AND r.key IN ('tenant_admin', 'finance')) OR
   (p.key = 'legacy_archive:read_yard' AND r.key IN ('tenant_admin', 'manager', 'operator', 'finance', 'auditor')) OR
   (p.key = 'legacy_archive:read_people' AND r.key IN ('tenant_admin', 'auditor')) OR
   (p.key = 'legacy_archive:read_access_log' AND r.key IN ('tenant_admin', 'auditor')) OR
   (p.key = 'legacy_archive:read_media' AND r.key IN ('tenant_admin', 'manager', 'operator', 'finance', 'auditor'))
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
