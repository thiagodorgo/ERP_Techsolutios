-- B-LEG-M11-03 — catálogo fixo ampliado e ajuste individual de permissão.
-- Migração aditiva, tenant-first, com revogação lógica. Nenhum papel livre por organização nasce aqui.
-- ROLLBACK MANUAL: remover role_permissions/roles/permissões listados abaixo e então DROP TABLE user_permission_grants.

BEGIN;

CREATE TABLE "user_permission_grants" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "permission_id" UUID NOT NULL,
  "effect" TEXT NOT NULL,
  "starts_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMPTZ(6),
  "revoked_at" TIMESTAMPTZ(6),
  "reason" TEXT NOT NULL,
  "created_by" UUID NOT NULL,
  "updated_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "user_permission_grants_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "user_permission_grants_effect_check" CHECK ("effect" IN ('allow', 'deny')),
  CONSTRAINT "user_permission_grants_reason_check" CHECK (length(btrim("reason")) > 0),
  CONSTRAINT "user_permission_grants_validity_check" CHECK (
    ("effect" = 'deny' OR "expires_at" IS NOT NULL)
    AND ("expires_at" IS NULL OR "expires_at" > "starts_at")
  )
);

CREATE UNIQUE INDEX "user_permission_grants_tenant_id_id_key"
  ON "user_permission_grants"("tenant_id", "id");
CREATE UNIQUE INDEX "user_permission_grants_tenant_user_permission_effect_key"
  ON "user_permission_grants"("tenant_id", "user_id", "permission_id", "effect");
CREATE INDEX "user_permission_grants_active_idx"
  ON "user_permission_grants"("tenant_id", "user_id", "revoked_at", "starts_at", "expires_at");
CREATE INDEX "user_permission_grants_permission_idx"
  ON "user_permission_grants"("tenant_id", "permission_id");
CREATE INDEX "user_permission_grants_created_by_idx"
  ON "user_permission_grants"("tenant_id", "created_by");
CREATE INDEX "user_permission_grants_updated_by_idx"
  ON "user_permission_grants"("tenant_id", "updated_by");

ALTER TABLE "user_permission_grants"
  ADD CONSTRAINT "user_permission_grants_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "user_permission_grants_tenant_user_fkey"
  FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "user_permission_grants_permission_id_fkey"
  FOREIGN KEY ("permission_id") REFERENCES "permissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "user_permission_grants_tenant_created_by_fkey"
  FOREIGN KEY ("tenant_id", "created_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "user_permission_grants_tenant_updated_by_fkey"
  FOREIGN KEY ("tenant_id", "updated_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "user_permission_grants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "user_permission_grants" FORCE ROW LEVEL SECURITY;
CREATE POLICY "user_permission_grants_tenant_isolation" ON "user_permission_grants"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

INSERT INTO permissions (key, description)
SELECT key, 'Permissão do catálogo fixo da migração M11.'
FROM unnest(ARRAY[
  'auction:manage','cost_centers:read','cost_centers:create','cost_centers:update',
  'financial_categories:read','financial_categories:create','financial_categories:update',
  'fiscal_documents:read','fiscal_documents:issue','fiscal_documents:cancel',
  'help_articles:read','help_articles:manage','impound:correct_entry_date','impound:void',
  'late_entry:grant','legacy_archive:read','legacy_archive:read_financial','release:revert',
  'reports:billing','reports:billing_monthly','reports:receipts','reports:services_by_vehicle',
  'reports:statistics','reports:yard_in_out','reports:yard_removals','reports:yard_stock',
  'impound:read_notifications'
]) AS key
ON CONFLICT (key) DO NOTHING;

-- Catálogo versionado de telas atuais. A ação continua separada; `screen:*` permite
-- negar uma tela individual sem criar perfil livre por organização.
INSERT INTO permissions (key, description)
SELECT key, 'Tela classificada no catálogo M11-03.'
FROM unnest(ARRAY[
  'screen:tenant.dashboard','screen:tenant.checklists','screen:tenant.settings','screen:tenant.users',
  'screen:tenant.audit','screen:tenant.billing','screen:tenant.notifications','screen:tenant.notificationsCentral',
  'screen:operations.checklists','screen:operations.checklistRun','screen:operations.workOrders',
  'screen:operations.map','screen:operations.fieldOperators','screen:operations.quotes',
  'screen:operations.dispatches','screen:logistics.dashboard','screen:logistics.routes','screen:logistics.map',
  'screen:finance.dashboard','screen:finance.charges','screen:finance.invoices','screen:finance.payments',
  'screen:finance.cheques','screen:finance.period_closes','screen:group.panel','screen:telemetry.quilometragem',
  'screen:telemetry.acessos','screen:telemetry.recusas','screen:telemetry.dispositivos',
  'screen:telemetry.rastreamento','screen:patios.yards','screen:patios.processes','screen:patios.releases',
  'screen:patios.auctions','screen:patios.profiles','screen:patios.tariffs','screen:operations.approvals',
  'screen:registry.customers','screen:registry.branches','screen:registry.suppliers','screen:registry.vehicles',
  'screen:registry.teams','screen:registry.operatorProfiles','screen:registry.serviceCatalog',
  'screen:registry.priceTables','screen:registry.tariffs','screen:registry.tags','screen:registry.pois',
  'screen:patios.dashboard','screen:fleet.fuel','screen:fleet.maintenance','screen:fleet.fines',
  'screen:fleet.insurance','screen:fleet.damages','screen:fleet.statement','screen:inventory.items',
  'screen:finance.commissions','screen:finance.receivables','screen:finance.payables','screen:tenant.usersWeb',
  'screen:tenant.userAccess','screen:tenant.userSessions','screen:tenant.auditWeb',
  'screen:operations.approvalDetail','screen:patios.yardDetail','screen:patios.processDetail',
  'screen:fleet.statementDetail','screen:inventory.itemDetail','screen:tenant.userLogs',
  'screen:operations.fieldOperatorsWeb','screen:operations.dispatchConsole','screen:tenant.checklistEditor',
  'screen:operations.workOrderCreate','screen:operations.workOrderDetail',
  'screen:patios.notifications','screen:registry.vehicleTypes'
]) AS key
ON CONFLICT (key) DO NOTHING;

WITH fixed_roles(key, name, kind) AS (
  VALUES
    ('legacy_consultation','Consulta','principal'),
    ('legacy_management_consultation','Consulta gerencial','principal'),
    ('legacy_yard_operator','Operador de pátio','principal'),
    ('legacy_release_operator','Liberação','principal'),
    ('legacy_yard_supervisor','Supervisor de pátio','principal'),
    ('legacy_unit_manager','Gestor de unidade','principal'),
    ('legacy_unit_authority_manager','Gestor de unidade — autoridade','principal'),
    ('legacy_finance','Financeiro','principal'),
    ('legacy_complement_void_impound','Anular lançamento','complement'),
    ('legacy_complement_revert_release','Estornar liberação','complement'),
    ('legacy_complement_issue_fiscal_document','Emitir nota do veículo','complement'),
    ('legacy_complement_manage_fiscal_documents','Documentos fiscais — ver e cancelar','complement'),
    ('legacy_complement_read_fiscal_documents','Ver documentos fiscais','complement'),
    ('legacy_complement_manage_financial_titles','Contas a pagar/receber — lançar títulos','complement'),
    ('legacy_complement_manage_users','Gestão de usuários','complement'),
    ('legacy_complement_notify_presentations','Notificar e veículos a apresentar','complement'),
    ('legacy_complement_transport_authorizations','Veículos autorizados a transportar','complement'),
    ('legacy_complement_management_reports','Relatórios gerenciais','complement')
)
INSERT INTO roles (key, name, scope)
SELECT f.key, f.name, 'tenant'
FROM fixed_roles f
WHERE NOT EXISTS (SELECT 1 FROM roles r WHERE r.key = f.key AND r.tenant_id IS NULL);

-- Categorias principais recebem a lista de telas; módulo e ação continuam obrigatórios no backend.
-- Complementos não concedem tela sozinhos. Um deny individual `screen:*` vence este allow de perfil.
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN (
    'super_admin','platform_admin','tenant_admin',
    'legacy_consultation','legacy_management_consultation','legacy_yard_operator','legacy_release_operator',
    'legacy_yard_supervisor','legacy_unit_manager','legacy_unit_authority_manager','legacy_finance'
  )
  AND p.key LIKE 'screen:%'
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- Produção executa migrate deploy sem seed: administradores recebem as novas chaves no banco.
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN ('super_admin', 'platform_admin', 'tenant_admin')
  AND p.key = ANY(ARRAY[
    'auction:manage','cost_centers:read','cost_centers:create','cost_centers:update',
    'financial_categories:read','financial_categories:create','financial_categories:update',
    'fiscal_documents:read','fiscal_documents:issue','fiscal_documents:cancel',
    'help_articles:read','help_articles:manage','impound:correct_entry_date','impound:void',
    'late_entry:grant','legacy_archive:read','legacy_archive:read_financial','release:revert',
    'reports:billing','reports:billing_monthly','reports:receipts','reports:services_by_vehicle',
    'reports:statistics','reports:yard_in_out','reports:yard_removals','reports:yard_stock',
    'impound:read_notifications'
  ])
ON CONFLICT (role_id, permission_id) DO NOTHING;

WITH profile_permissions(role_key, permission_keys) AS (
  VALUES
    ('legacy_consultation', 'dashboard:read help_articles:read impound:read legacy_archive:read notifications:read notifications:update reports:yard_in_out reports:yard_removals'),
    ('legacy_management_consultation', 'dashboard:read help_articles:read impound:read legacy_archive:read notifications:read notifications:update reports:yard_in_out reports:yard_removals branches:read operator_profiles:read price_tables:read reports:billing reports:services_by_vehicle reports:statistics reports:yard_stock suppliers:read tariffs:read teams:read users.read vehicles:read yard:read'),
    ('legacy_yard_operator', 'dashboard:read help_articles:read impound:read legacy_archive:read notifications:read notifications:update reports:yard_in_out reports:yard_removals auction:manage checklist_runs:read checklist_runs:create checklist_runs:update checklist_runs:complete impound:allocate impound:create impound:inspect impound:transition impound:update release:process'),
    ('legacy_release_operator', 'dashboard:read help_articles:read impound:read legacy_archive:read notifications:read notifications:update reports:yard_in_out reports:yard_removals auction:manage checklist_runs:read checklist_runs:create checklist_runs:update checklist_runs:complete impound:allocate impound:create impound:inspect impound:transition impound:update release:process charging:read charging:online_payment charging:settle'),
    ('legacy_yard_supervisor', 'dashboard:read help_articles:read impound:read legacy_archive:read notifications:read notifications:update reports:yard_in_out reports:yard_removals auction:manage checklist_runs:read checklist_runs:create checklist_runs:update checklist_runs:complete impound:allocate impound:create impound:inspect impound:transition impound:update release:process charging:read charging:create charging:online_payment charging:settle impound:correct_entry_date impound:notify release:revert impound:read_notifications'),
    ('legacy_finance', 'dashboard:read help_articles:read notifications:read notifications:update legacy_archive:read_financial financial_accounts:read financial_accounts:create financial_accounts:update financial_titles:read financial_titles:create financial_titles:update financial_entries:read financial_entries:create financial_entries:update suppliers:read suppliers:create suppliers:update cost_centers:read cost_centers:create cost_centers:update financial_categories:read financial_categories:create financial_categories:update reports:billing reports:billing_monthly reports:receipts'),
    ('legacy_complement_void_impound', 'impound:void'),
    ('legacy_complement_revert_release', 'release:revert'),
    ('legacy_complement_issue_fiscal_document', 'fiscal_documents:issue'),
    ('legacy_complement_manage_fiscal_documents', 'fiscal_documents:read fiscal_documents:cancel legacy_archive:read_financial'),
    ('legacy_complement_read_fiscal_documents', 'fiscal_documents:read legacy_archive:read_financial'),
    ('legacy_complement_manage_financial_titles', 'financial_titles:read financial_titles:create financial_titles:update suppliers:read suppliers:create suppliers:update'),
    ('legacy_complement_manage_users', 'users.read users.manage late_entry:grant operator_profiles:read operator_profiles:create'),
    ('legacy_complement_notify_presentations', 'impound:notify impound:read_notifications'),
    ('legacy_complement_transport_authorizations', 'vehicles:read vehicles:create vehicles:update'),
    ('legacy_complement_management_reports', 'reports:billing reports:billing_monthly reports:receipts reports:services_by_vehicle reports:statistics reports:yard_stock')
), expanded AS (
  SELECT role_key, regexp_split_to_table(permission_keys, ' ') AS permission_key
  FROM profile_permissions
)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM expanded e
JOIN roles r ON r.key = e.role_key AND r.tenant_id IS NULL
JOIN permissions p ON p.key = e.permission_key
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- Os dois gestores compartilham o conjunto amplo; as exclusões são explícitas no catálogo.
INSERT INTO role_permissions (role_id, permission_id)
SELECT target.id, rp.permission_id
FROM roles source
JOIN role_permissions rp ON rp.role_id = source.id
CROSS JOIN roles target
WHERE source.key = 'legacy_yard_supervisor' AND source.tenant_id IS NULL
  AND target.key IN ('legacy_unit_manager', 'legacy_unit_authority_manager') AND target.tenant_id IS NULL
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.key = ANY(ARRAY[
  'branches:read','branches:create','branches:update','financial_accounts:read','financial_accounts:create',
  'financial_accounts:update','fiscal_documents:issue','help_articles:manage','late_entry:grant',
  'legacy_archive:read_financial','operator_profiles:read','operator_profiles:create','operator_profiles:update',
  'price_tables:read','price_tables:create','price_tables:update','reports:billing',
  'reports:services_by_vehicle','reports:statistics','reports:yard_stock','roles.manage','suppliers:read',
  'suppliers:create','suppliers:update','tariffs:read','tariffs:create','tariffs:update','teams:read',
  'teams:create','teams:update','users.read','users.manage','vehicles:read','vehicles:create','vehicles:update',
  'yard:read','yard:create','yard:update'
])
WHERE r.key IN ('legacy_unit_manager','legacy_unit_authority_manager') AND r.tenant_id IS NULL
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key = 'impound:void'
WHERE r.key = 'legacy_unit_manager' AND r.tenant_id IS NULL
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- A autoridade não herda cobrança on-line por arrasto do supervisor.
DELETE FROM role_permissions rp
USING roles r, permissions p
WHERE rp.role_id = r.id AND rp.permission_id = p.id
  AND r.key = 'legacy_unit_authority_manager' AND r.tenant_id IS NULL
  AND p.key = 'charging:online_payment';

COMMIT;
