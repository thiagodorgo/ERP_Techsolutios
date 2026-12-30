-- CA-07: aplicar na mesma subida de 20270111040000_checklist_collection_web.
-- A chave estreia naquela migração e ainda não existe na versão em produção.
-- A semeadura publicada alcança papéis locais homônimos. As atribuições canônicas
-- de gestão usam papéis globais. Esta correção preserva os papéis globais,
-- as outras permissões e as concessões individuais.

BEGIN;

LOCK TABLE roles IN SHARE MODE;
LOCK TABLE role_permissions IN SHARE ROW EXCLUSIVE MODE;

-- Uma concessão local fora da lista não veio de 20270111040000. Preserve-a e
-- interrompa a subida para que a origem seja conferida antes de qualquer remoção.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM role_permissions AS rp
    JOIN roles AS r ON r.id = rp.role_id
    JOIN permissions AS p ON p.id = rp.permission_id
    WHERE p.key = 'checklist_runs:execute_collection_exception'
      AND r.tenant_id IS NOT NULL
      AND r.key NOT IN ('super_admin', 'tenant_admin', 'manager', 'legacy_unit_manager')
  ) THEN
    RAISE EXCEPTION 'Unexpected local role grant for checklist_runs:execute_collection_exception'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DELETE FROM role_permissions AS rp
USING roles AS r, permissions AS p
WHERE rp.role_id = r.id
  AND rp.permission_id = p.id
  AND p.key = 'checklist_runs:execute_collection_exception'
  AND r.tenant_id IS NOT NULL
  AND r.key IN ('super_admin', 'tenant_admin', 'manager', 'legacy_unit_manager');

COMMIT;
