-- B-LEG-M01-01b — provisiona as 4 chaves das filas de saída R (Outros Destinos) e O (Ordens Judiciais).
--
-- As chaves de tela (screen:patios.otherDestinations/judicialRemovals) nascem do catálogo de navegação
-- (navigation.registry.ts, status "planned"; a tela web é da 01c). As de operação
-- (impound:read_other_destinations/judicial_removals) governam a leitura REAL das filas no backend (EM-3c):
-- a chave de tela só habilita menu/rota; sem a operação o backend devolve 403 (T-25).
--
-- Em produção o deploy roda só `prisma migrate deploy` (sem db:seed): sem esta migração as permissões
-- nasceriam MORTAS. Aditiva e idempotente (ON CONFLICT DO NOTHING nos três passos), transacional.
-- Distribuição espelha o runtime (catalog.ts/legacy-access.catalog.ts):
--   operação → super_admin/platform_admin/tenant_admin (catálogo integral) + manager + perfis de pátio/gestão
--              do legado (YARD_WORK: OPER/LIB/SUP/GEST/GESTA). NÃO consulta/consulta-gerencial/financeiro.
--   tela     → todos os perfis principais (padrão B-LEG-M11-03), inclusive consulta e financeiro.
--
-- ROLLBACK (manual):
--   DELETE FROM role_permissions rp USING permissions p
--     WHERE rp.permission_id = p.id AND p.key IN
--       ('impound:read_other_destinations','impound:read_judicial_removals',
--        'screen:patios.otherDestinations','screen:patios.judicialRemovals');
--   DELETE FROM permissions WHERE key IN
--     ('impound:read_other_destinations','impound:read_judicial_removals',
--      'screen:patios.otherDestinations','screen:patios.judicialRemovals');

BEGIN;

INSERT INTO permissions (key, description)
VALUES
  ('impound:read_other_destinations', 'Ler a fila de saídas para outros destinos (R) no console de pátio.'),
  ('impound:read_judicial_removals', 'Ler a fila de saídas por ordem judicial (O) e os dados da ordem no console de pátio.'),
  ('screen:patios.otherDestinations', 'Tela Outros Destinos (fila R de saídas de custódia).'),
  ('screen:patios.judicialRemovals', 'Tela Ordens Judiciais (fila O de saídas por ordem judicial).')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE r.tenant_id IS NULL
   AND p.key = ANY(ARRAY['impound:read_other_destinations', 'impound:read_judicial_removals'])
   AND r.key IN (
     'super_admin', 'platform_admin', 'tenant_admin', 'manager',
     'legacy_yard_operator', 'legacy_release_operator', 'legacy_yard_supervisor',
     'legacy_unit_manager', 'legacy_unit_authority_manager'
   )
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE r.tenant_id IS NULL
   AND p.key = ANY(ARRAY['screen:patios.otherDestinations', 'screen:patios.judicialRemovals'])
   AND r.key IN (
     'super_admin', 'platform_admin', 'tenant_admin',
     'legacy_consultation', 'legacy_management_consultation', 'legacy_yard_operator',
     'legacy_release_operator', 'legacy_yard_supervisor', 'legacy_unit_manager',
     'legacy_unit_authority_manager', 'legacy_finance'
   )
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
