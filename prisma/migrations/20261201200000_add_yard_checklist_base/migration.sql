-- B-LEG-M02-01 — fases de vistoria do pátio e aplicabilidade automática pelo tipo do veículo.
-- A migração só amplia vocabulários e acrescenta o eixo; registros existentes permanecem válidos.
BEGIN;

ALTER TABLE "checklist_applicability_rules"
  ADD COLUMN "vehicle_inspection_type" TEXT;

ALTER TABLE "checklist_applicability_rules"
  ADD CONSTRAINT "checklist_applicability_rules_vehicle_inspection_type_chk"
  CHECK (
    "vehicle_inspection_type" IS NULL OR
    "vehicle_inspection_type" IN ('CAR', 'MOTORCYCLE', 'TRUCK', 'TRAILER')
  );

DROP INDEX "checklist_applicability_rules_bucket_key";
CREATE UNIQUE INDEX "checklist_applicability_rules_bucket_key"
  ON "checklist_applicability_rules" (
    "tenant_id", "service_catalog_id", "service_type", "customer_id", "vehicle_inspection_type", "role"
  ) NULLS NOT DISTINCT
  WHERE "is_active" AND "deleted_at" IS NULL;
CREATE INDEX "checklist_applicability_rules_vehicle_inspection_role_idx"
  ON "checklist_applicability_rules" ("tenant_id", "vehicle_inspection_type", "role");

ALTER TABLE "checklist_applicability_rules" DROP CONSTRAINT "checklist_applicability_rules_role_chk";
ALTER TABLE "work_order_checklists" DROP CONSTRAINT "work_order_checklists_role_chk";
ALTER TABLE "checklist_runs" DROP CONSTRAINT "checklist_runs_role_chk";

ALTER TABLE "checklist_applicability_rules"
  ADD CONSTRAINT "checklist_applicability_rules_role_chk"
  CHECK ("role" IN ('collection', 'delivery', 'generic', 'custody_yard', 'custody_exit'));
ALTER TABLE "work_order_checklists"
  ADD CONSTRAINT "work_order_checklists_role_chk"
  CHECK ("role" IN ('collection', 'delivery', 'generic', 'custody_yard', 'custody_exit'));
ALTER TABLE "checklist_runs"
  ADD CONSTRAINT "checklist_runs_role_chk"
  CHECK ("role" IS NULL OR "role" IN ('collection', 'delivery', 'generic', 'custody_yard', 'custody_exit'));

INSERT INTO permissions (key, description)
VALUES (
  'impound:yard_checklist_create',
  'Criar vistoria de entrada ou saída do pátio pela porta server-driven ligada à custódia.'
)
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'impound:yard_checklist_create'
   AND r.key IN (
     'super_admin', 'tenant_admin', 'platform_admin', 'field_technician',
     'legacy_yard_operator', 'legacy_release_operator', 'legacy_yard_supervisor',
     'legacy_unit_manager', 'legacy_unit_authority_manager'
   )
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
