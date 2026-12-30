-- CA-07: aplicar na mesma subida de 20270111040000_checklist_collection_web.
-- A chave estreia naquela migração e ainda não existe na versão em produção.
-- A semeadura publicada alcança papéis locais homônimos. As atribuições canônicas
-- de gestão usam papéis globais. Esta correção preserva os papéis globais,
-- as outras permissões e as concessões individuais.

BEGIN;

DELETE FROM role_permissions AS rp
USING roles AS r, permissions AS p
WHERE rp.role_id = r.id
  AND rp.permission_id = p.id
  AND p.key = 'checklist_runs:execute_collection_exception'
  AND r.tenant_id IS NOT NULL;

COMMIT;
