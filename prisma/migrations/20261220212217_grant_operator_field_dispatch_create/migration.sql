-- B-MAPA-OPERADOR-ALOCA (D-DONO-1512-OPERADOR-ALOCA) — concede `field_dispatch:create` ao papel `operator`
-- (alocação de chamado no Mapa Operacional: cria despacho atribuído, cria rascunho e ativa rascunho).
--
-- Aditiva e idempotente (ON CONFLICT DO NOTHING). A chave já existe (manager, field_dispatcher e os administradores);
-- só a relação operator × chave é nova. O recorte de escrita do operador (o pátio da OS, resolvido no servidor pela
-- unidade da autoridade; P-OPALOCA-RECORTE = A) é imposto no código, em `field-dispatch-allocation-scope.ts`.
--
-- Diferente do molde dos painéis (que filtra papéis globais): a chave vai para TODO papel `operator`, global e de
-- organização, sem filtro.
--
-- ROLLBACK (runbook, MANUAL; tira só o par operator × chave — a chave fica, porque outros papéis a usam):
--   DELETE FROM role_permissions rp USING permissions p, roles r
--    WHERE rp.permission_id = p.id AND rp.role_id = r.id AND p.key = 'field_dispatch:create' AND r.key = 'operator';

BEGIN;

INSERT INTO permissions (key, description)
VALUES ('field_dispatch:create', 'Cria despacho de campo (OS atribuída ou rascunho).')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'field_dispatch:create'
   AND r.key = 'operator'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
