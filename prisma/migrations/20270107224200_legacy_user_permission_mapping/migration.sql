-- B-LEG-M11-09a — sugestão de papéis e permissões para reconciliação de usuários legados.
-- Volta manual somente antes de carga autorizada, com autorização explícita: em uma
-- transação, remova os cinco CHECKs abaixo e depois as seis colunas adicionadas aqui.
BEGIN;
ALTER TABLE "legacy_user_reconciliations" ADD COLUMN "legacy_profile_key" TEXT;
ALTER TABLE "legacy_user_reconciliations" ADD COLUMN "permission_mapping_version" TEXT;
ALTER TABLE "legacy_user_reconciliations" ADD COLUMN "permission_mapping_issue" TEXT;
ALTER TABLE "legacy_user_reconciliations" ADD COLUMN "mapped_role_keys" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "legacy_user_reconciliations" ADD COLUMN "mapped_permission_keys" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "legacy_user_reconciliations" ADD COLUMN "withheld_capabilities" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "legacy_user_reconciliations" ADD CONSTRAINT "legacy_user_reconciliations_mapping_issue_chk" CHECK ("permission_mapping_issue" IS NULL OR "permission_mapping_issue" IN ('map_missing','map_not_validated','legacy_profile_missing','legacy_profile_unmapped','authority_portal_only','mapping_row_mismatch'));
ALTER TABLE "legacy_user_reconciliations" ADD CONSTRAINT "legacy_user_reconciliations_mapped_roles_chk" CHECK ("mapped_role_keys" <@ ARRAY['legacy_consultation','legacy_management_consultation','legacy_yard_operator','legacy_release_operator','legacy_yard_supervisor','legacy_unit_manager','legacy_unit_authority_manager','legacy_finance','legacy_complement_void_impound','legacy_complement_revert_release','legacy_complement_issue_fiscal_document','legacy_complement_manage_fiscal_documents','legacy_complement_read_fiscal_documents','legacy_complement_manage_financial_titles','legacy_complement_manage_users','legacy_complement_notify_presentations','legacy_complement_transport_authorizations','legacy_complement_management_reports']::TEXT[]);
ALTER TABLE "legacy_user_reconciliations" ADD CONSTRAINT "legacy_user_reconciliations_mapping_coherence_chk" CHECK ((cardinality("mapped_role_keys") = 0 AND cardinality("mapped_permission_keys") = 0) OR ("permission_mapping_version" IS NOT NULL AND "permission_mapping_issue" IS NULL AND "status" <> 'permission_pending'));
ALTER TABLE "legacy_user_reconciliations" ADD CONSTRAINT "legacy_user_reconciliations_mapped_permissions_chk" CHECK ("mapped_permission_keys" <@ ARRAY['financial_payables:read','financial_payables:create','financial_payables:update','suppliers:read','suppliers:create','suppliers:update']::TEXT[]);
ALTER TABLE "legacy_user_reconciliations" ADD CONSTRAINT "legacy_user_reconciliations_withheld_chk" CHECK ("withheld_capabilities" <@ ARRAY['F10','F11']::TEXT[]);
COMMIT;
