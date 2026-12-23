-- B-LEG-M02-09 — provisiona `screen:patios.inspectionReview` no banco (tela "Conferência de vistorias", modo F da
-- Análise de Veículos em Pátio do sistema anterior).
--
-- A tela entra no catálogo de navegação (navigation.registry.ts, id `patios.inspectionReview` → permissão
-- `screen:patios.inspectionReview`). Em produção o deploy roda só `prisma migrate deploy` (sem `db:seed`): sem esta
-- migração a permissão nasceria MORTA e os perfis do legado receberiam 403 na leitura da fila.
--
-- Segurança: aditiva e idempotente (ON CONFLICT DO NOTHING nos dois passos). Só permissão de TELA; a leitura segue
-- exigindo impound:read e o envio de foto segue exigindo impound:inspect, como hoje.
-- Distribuição: a mesma de toda tela `screen:*` (padrão B-LEG-M11-03): super_admin, tenant_admin e os perfis
-- principais do legado.
--
-- ROLLBACK (manual):
--   DELETE FROM role_permissions rp USING permissions p
--     WHERE rp.permission_id = p.id AND p.key = 'screen:patios.inspectionReview';
--   DELETE FROM permissions WHERE key = 'screen:patios.inspectionReview';

BEGIN;

INSERT INTO permissions (key, description)
VALUES ('screen:patios.inspectionReview', 'Tela Conferência de vistorias (fotos de entrada e saída dos veículos em pátio).')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE r.tenant_id IS NULL
   AND p.key = 'screen:patios.inspectionReview'
   AND r.key IN (
     'super_admin', 'platform_admin', 'tenant_admin',
     'legacy_consultation', 'legacy_management_consultation', 'legacy_yard_operator',
     'legacy_release_operator', 'legacy_yard_supervisor', 'legacy_unit_manager',
     'legacy_unit_authority_manager', 'legacy_finance'
   )
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
