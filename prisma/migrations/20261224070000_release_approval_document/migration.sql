-- B-SUPERVISOR-AUTORIZA-SAIDA (1ª fatia) — a autorização da saída guarda QUAL documento a sustenta e, quando quem
-- conferiu o sistema antigo é quem autoriza, o motivo escrito. Supervisor de pátio e Gestor de unidade passam a autorizar.
-- As duas colunas nascem vazias: autorização do portal da autoridade e as que já existem ficam como estão, e nenhuma linha
-- é alterada aqui. A ligação com o anexo é composta e restritiva: o documento de uma autorização não some do banco.
-- Só papel de SISTEMA (`tenant_id IS NULL`), como a 20261223120000: o papel próprio de uma organização é dela.
-- A chave `release:approve` até aqui só nascia pela semente, que o deploy de produção não roda: sem a linha em `permissions`,
-- a concessão não acharia o que conceder e passaria em silêncio. Por isso a migração a cria, se faltar; a volta não a retira.
-- Aditiva e idempotente. Volta atrás manual (nunca automática):
--   DELETE FROM role_permissions rp USING roles r, permissions p
--    WHERE rp.role_id = r.id AND rp.permission_id = p.id AND r.tenant_id IS NULL
--      AND p.key = 'release:approve'
--      AND r.key IN ('legacy_yard_supervisor', 'legacy_unit_manager');
--   ALTER TABLE impound_releases DROP COLUMN IF EXISTS authority_document_id;
--   ALTER TABLE impound_releases DROP COLUMN IF EXISTS authority_same_person_reason;
BEGIN;

ALTER TABLE impound_releases
  ADD COLUMN IF NOT EXISTS authority_document_id UUID,
  ADD COLUMN IF NOT EXISTS authority_same_person_reason VARCHAR(500);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'impound_releases_tenant_id_authority_document_id_fkey' AND conrelid = 'impound_releases'::regclass
  ) THEN
    ALTER TABLE impound_releases
      ADD CONSTRAINT impound_releases_tenant_id_authority_document_id_fkey
      FOREIGN KEY (tenant_id, authority_document_id) REFERENCES attachments (tenant_id, id)
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS impound_releases_tenant_id_authority_document_id_idx
  ON impound_releases (tenant_id, authority_document_id);

INSERT INTO permissions (key, description) VALUES
  ('release:approve', 'Registrar a autorizacao da autoridade para a liberacao do veiculo (Processo de custodia) do tenant.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN ('legacy_yard_supervisor', 'legacy_unit_manager')
  AND p.key = 'release:approve'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
