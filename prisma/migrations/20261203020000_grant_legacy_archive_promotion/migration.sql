-- B-LEG-M14-03P — ativa somente a chave da promoção auditada do arquivo (registro encerrado →
-- processo novo ligado ao histórico) e amplia o tipo fechado da fila durável com a entidade de
-- promoção. Uso único, validade de 24 h e decisão por OUTRO administrador da organização
-- (pergunta 12 do M14, decidida na recomendação — D-MIG-LOTE-DECISOES-NA-RECOMENDACAO).
BEGIN;

ALTER TABLE "operational_approvals"
  DROP CONSTRAINT "operational_approvals_entity_type_check";

ALTER TABLE "operational_approvals"
  ADD CONSTRAINT "operational_approvals_entity_type_check"
  CHECK ("entity_type" IN ('work_order', 'checklist_run', 'evidence', 'legacy_archive_export', 'legacy_archive_promotion'));

INSERT INTO permissions (key, description) VALUES
  ('legacy_archive:promote', 'Promover registro encerrado do arquivo do sistema antigo a trabalho novo, com aprovação de outro administrador.')
ON CONFLICT (key) DO NOTHING;

-- Concessão mínima: somente o administrador da organização (o aprovador é outro tenant_admin,
-- exigido no serviço de aprovações; papéis de plataforma não executam promoção — o serviço recusa).
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'legacy_archive:promote' AND r.key = 'tenant_admin'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
