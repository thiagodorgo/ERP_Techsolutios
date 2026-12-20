-- B-PERM-LEILAO-ENVIO-ADMIN — concede `auction:send_lot` aos papéis da organização que o dono autorizou (decisão 18
-- e respostas de 19/12): tenant_admin, manager, legacy_unit_manager, legacy_unit_authority_manager e
-- legacy_yard_supervisor; papéis globais e cópias por organização. A plataforma nunca recebe a chave por papel.
-- SEG-PERM: grant tenant_admin decisoes-dono.md:1963 + R1 (manager, legacy_unit_manager, legacy_unit_authority_manager não são admin) + R3 (legacy_yard_supervisor)
-- Aditiva e idempotente: só INSERT ... ON CONFLICT DO NOTHING; nada é apagado nem reescrito.
-- Rollback manual (nunca automático):
--   BEGIN;
--   SET LOCAL row_security = off;
--   DELETE FROM role_permissions rp USING roles r, permissions p
--    WHERE rp.role_id = r.id AND rp.permission_id = p.id
--      AND p.key = 'auction:send_lot'
--      AND r.key IN ('tenant_admin', 'manager', 'legacy_unit_manager', 'legacy_unit_authority_manager', 'legacy_yard_supervisor');
--   COMMIT;
BEGIN;

-- FAIL-CLOSED sob FORCE RLS de `roles`: sem visibilidade global o PostgreSQL recusa, em vez de casar só os globais.
SET LOCAL row_security = off;

INSERT INTO permissions (key, description)
VALUES ('auction:send_lot', 'Autorizar o preparo e o envio do lote de um leilão ao leiloeiro.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'auction:send_lot'
   AND r.key IN ('tenant_admin', 'manager', 'legacy_unit_manager', 'legacy_unit_authority_manager', 'legacy_yard_supervisor')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
