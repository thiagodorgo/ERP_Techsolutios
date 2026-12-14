-- B-LEG-M05-08a — Veiculos a apresentar: permissoes proprias (PLANO/M05.md:330-352; R-1866).
-- As 4 chaves nascem BLOQUEADAS para super_admin, platform_admin e tenant_admin (decisoes-dono ideia 5, "permissao
-- nova nasce bloqueada"): NENHUMA tupla desses papeis neste VALUES e nenhuma linha de platform_admin e semeada.
-- A operacao e aditiva e idempotente; o backend continua sendo a autoridade de autorizacao.

BEGIN;

INSERT INTO permissions (key, description) VALUES
  ('presentation:read', 'Veiculos a apresentar - consultar obrigacoes, historico e impressao.'),
  ('presentation:manage', 'Veiculos a apresentar - baixar como apresentado, notificar e corrigir.'),
  ('presentation:void', 'Veiculos a apresentar - anular a obrigacao com motivo.'),
  ('screen:patios.presentations', 'Tela Patios - Veiculos a apresentar.')
ON CONFLICT (key) DO NOTHING;

WITH grants(role_key, permission_key) AS (
  VALUES
    ('manager', 'presentation:read'),
    ('operator', 'presentation:read'),
    ('legacy_consultation', 'presentation:read'),
    ('legacy_management_consultation', 'presentation:read'),
    ('legacy_yard_operator', 'presentation:read'),
    ('legacy_release_operator', 'presentation:read'),
    ('legacy_yard_supervisor', 'presentation:read'),
    ('legacy_unit_manager', 'presentation:read'),
    ('legacy_unit_authority_manager', 'presentation:read'),
    ('legacy_complement_notify_presentations', 'presentation:read'),
    ('manager', 'presentation:manage'),
    ('legacy_yard_supervisor', 'presentation:manage'),
    ('legacy_unit_manager', 'presentation:manage'),
    ('legacy_unit_authority_manager', 'presentation:manage'),
    ('legacy_complement_notify_presentations', 'presentation:manage'),
    ('manager', 'presentation:void'),
    ('legacy_unit_manager', 'presentation:void'),
    ('legacy_unit_authority_manager', 'presentation:void'),
    ('manager', 'screen:patios.presentations'),
    ('operator', 'screen:patios.presentations'),
    ('legacy_consultation', 'screen:patios.presentations'),
    ('legacy_management_consultation', 'screen:patios.presentations'),
    ('legacy_yard_operator', 'screen:patios.presentations'),
    ('legacy_release_operator', 'screen:patios.presentations'),
    ('legacy_yard_supervisor', 'screen:patios.presentations'),
    ('legacy_unit_manager', 'screen:patios.presentations'),
    ('legacy_unit_authority_manager', 'screen:patios.presentations'),
    ('legacy_complement_notify_presentations', 'screen:patios.presentations')
)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM grants g
JOIN roles r ON r.key = g.role_key AND r.tenant_id IS NULL
JOIN permissions p ON p.key = g.permission_key
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
