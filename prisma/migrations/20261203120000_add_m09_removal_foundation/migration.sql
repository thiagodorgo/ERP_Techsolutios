-- B-LEG-M09-01 — fundação aditiva de dados de remoção e prestadores: unidade da autoridade (órgão/
-- delegacia/UOP/setor, separada da filial — P-M09-03=A), veículo/reboque de prestador terceirizado
-- (8 tipos fechados medidos do velho) e motorista terceirizado sem obrigatoriedade de conta.
-- Aditivo em authority_credentials (matrícula, cartão funcional, nome do agente, unidade) e em
-- work_orders (motivo, ocorrência, instante do chamado, km até o pátio, unidade da autoridade).
BEGIN;

CREATE TABLE "authority_units" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "tenant_id" UUID NOT NULL,
  "kind" TEXT NOT NULL, "name" TEXT NOT NULL,
  "parent_unit_id" UUID, "default_yard_id" UUID,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_by" UUID, "updated_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(), "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "authority_units_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "authority_units_kind_chk" CHECK ("kind" IN ('ORGAO','DELEGACIA','UOP','SETOR')),
  CONSTRAINT "authority_units_name_chk" CHECK (length(btrim("name")) > 0)
);
CREATE TABLE "provider_vehicles" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "tenant_id" UUID NOT NULL,
  "supplier_id" UUID, "plate" TEXT NOT NULL, "kind" TEXT NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT true, "authorized_until" TIMESTAMPTZ(6),
  "created_by" UUID, "updated_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(), "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "provider_vehicles_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "provider_vehicles_plate_chk" CHECK ("plate" ~ '^[A-Z0-9]{5,8}$'),
  CONSTRAINT "provider_vehicles_kind_chk" CHECK ("kind" IN ('PLATAFORMA_HIDRAULICA','RAMPA','LANCA','ASA_DELTA','MUNK','LANCA_CAMINHAO','PLATAFORMA_CAMINHAO','CARRO_MOTOS_SOS'))
);
CREATE TABLE "tow_drivers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(), "tenant_id" UUID NOT NULL,
  "supplier_id" UUID, "full_name" TEXT, "user_id" UUID, "usual_vehicle_id" UUID,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_by" UUID, "updated_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(), "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "tow_drivers_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "authority_credentials" ADD COLUMN "registration_number" TEXT;
ALTER TABLE "authority_credentials" ADD COLUMN "functional_card" TEXT;
ALTER TABLE "authority_credentials" ADD COLUMN "agent_name" TEXT;
ALTER TABLE "authority_credentials" ADD COLUMN "authority_unit_id" UUID;
ALTER TABLE "work_orders" ADD COLUMN "removal_reason" TEXT;
ALTER TABLE "work_orders" ADD COLUMN "occurrence_type" TEXT;
ALTER TABLE "work_orders" ADD COLUMN "removal_requested_at" TIMESTAMPTZ(6);
ALTER TABLE "work_orders" ADD COLUMN "tow_km_to_delivery" DECIMAL(10,1);
ALTER TABLE "work_orders" ADD COLUMN "authority_unit_id" UUID;

CREATE UNIQUE INDEX "authority_units_tenant_id_id_key" ON "authority_units"("tenant_id","id");
CREATE INDEX "authority_units_tenant_id_kind_is_active_idx" ON "authority_units"("tenant_id","kind","is_active");
CREATE INDEX "authority_units_tenant_id_parent_unit_id_idx" ON "authority_units"("tenant_id","parent_unit_id");
CREATE INDEX "authority_units_tenant_id_default_yard_id_idx" ON "authority_units"("tenant_id","default_yard_id");
CREATE UNIQUE INDEX "provider_vehicles_tenant_id_id_key" ON "provider_vehicles"("tenant_id","id");
CREATE INDEX "provider_vehicles_tenant_id_plate_idx" ON "provider_vehicles"("tenant_id","plate");
CREATE INDEX "provider_vehicles_tenant_id_supplier_id_idx" ON "provider_vehicles"("tenant_id","supplier_id");
CREATE INDEX "provider_vehicles_tenant_id_kind_is_active_idx" ON "provider_vehicles"("tenant_id","kind","is_active");
CREATE UNIQUE INDEX "tow_drivers_tenant_id_id_key" ON "tow_drivers"("tenant_id","id");
CREATE INDEX "tow_drivers_tenant_id_supplier_id_idx" ON "tow_drivers"("tenant_id","supplier_id");
CREATE INDEX "tow_drivers_tenant_id_user_id_idx" ON "tow_drivers"("tenant_id","user_id");
CREATE INDEX "tow_drivers_tenant_id_usual_vehicle_id_idx" ON "tow_drivers"("tenant_id","usual_vehicle_id");
CREATE INDEX "authority_credentials_tenant_id_authority_unit_id_idx" ON "authority_credentials"("tenant_id","authority_unit_id");
CREATE INDEX "work_orders_tenant_id_authority_unit_id_idx" ON "work_orders"("tenant_id","authority_unit_id");

ALTER TABLE "authority_units" ADD CONSTRAINT "authority_units_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "authority_units" ADD CONSTRAINT "authority_units_tenant_id_parent_unit_id_fkey" FOREIGN KEY ("tenant_id","parent_unit_id") REFERENCES "authority_units"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "authority_units" ADD CONSTRAINT "authority_units_tenant_id_default_yard_id_fkey" FOREIGN KEY ("tenant_id","default_yard_id") REFERENCES "yards"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "provider_vehicles" ADD CONSTRAINT "provider_vehicles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "provider_vehicles" ADD CONSTRAINT "provider_vehicles_tenant_id_supplier_id_fkey" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "suppliers"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "tow_drivers" ADD CONSTRAINT "tow_drivers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "tow_drivers" ADD CONSTRAINT "tow_drivers_tenant_id_supplier_id_fkey" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "suppliers"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "tow_drivers" ADD CONSTRAINT "tow_drivers_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id","user_id") REFERENCES "users"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "tow_drivers" ADD CONSTRAINT "tow_drivers_tenant_id_usual_vehicle_id_fkey" FOREIGN KEY ("tenant_id","usual_vehicle_id") REFERENCES "provider_vehicles"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "authority_credentials" ADD CONSTRAINT "authority_credentials_tenant_id_authority_unit_id_fkey" FOREIGN KEY ("tenant_id","authority_unit_id") REFERENCES "authority_units"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_tenant_id_authority_unit_id_fkey" FOREIGN KEY ("tenant_id","authority_unit_id") REFERENCES "authority_units"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "authority_units" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "authority_units" FORCE ROW LEVEL SECURITY;
CREATE POLICY "authority_units_tenant_isolation" ON "authority_units" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER TABLE "provider_vehicles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "provider_vehicles" FORCE ROW LEVEL SECURITY;
CREATE POLICY "provider_vehicles_tenant_isolation" ON "provider_vehicles" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER TABLE "tow_drivers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tow_drivers" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tow_drivers_tenant_isolation" ON "tow_drivers" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

INSERT INTO permissions (key, description) VALUES
  ('authority_units:read','Consultar unidades da autoridade'),
  ('authority_units:create','Cadastrar unidade da autoridade'),
  ('authority_units:update','Atualizar unidade da autoridade'),
  ('provider_vehicles:read','Consultar veículos e reboques de prestadores'),
  ('provider_vehicles:create','Cadastrar veículo ou reboque de prestador'),
  ('provider_vehicles:update','Atualizar veículo ou reboque de prestador'),
  ('tow_drivers:read','Consultar motoristas terceirizados'),
  ('tow_drivers:create','Cadastrar motorista terceirizado'),
  ('tow_drivers:update','Atualizar motorista terceirizado')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN ('super_admin','platform_admin','tenant_admin')
  AND p.key = ANY(ARRAY[
    'authority_units:read','authority_units:create','authority_units:update',
    'provider_vehicles:read','provider_vehicles:create','provider_vehicles:update',
    'tow_drivers:read','tow_drivers:create','tow_drivers:update'
  ])
ON CONFLICT (role_id, permission_id) DO NOTHING;

WITH grants(role_key, permission_key) AS (
  VALUES
  ('legacy_consultation','authority_units:read'),('legacy_consultation','provider_vehicles:read'),('legacy_consultation','tow_drivers:read'),
  ('legacy_management_consultation','authority_units:read'),('legacy_management_consultation','provider_vehicles:read'),('legacy_management_consultation','tow_drivers:read'),
  ('legacy_yard_operator','authority_units:read'),('legacy_yard_operator','provider_vehicles:read'),('legacy_yard_operator','tow_drivers:read'),
  ('legacy_release_operator','authority_units:read'),('legacy_release_operator','provider_vehicles:read'),('legacy_release_operator','tow_drivers:read'),
  ('legacy_yard_supervisor','authority_units:read'),('legacy_yard_supervisor','provider_vehicles:read'),('legacy_yard_supervisor','provider_vehicles:create'),('legacy_yard_supervisor','provider_vehicles:update'),('legacy_yard_supervisor','tow_drivers:read'),('legacy_yard_supervisor','tow_drivers:create'),('legacy_yard_supervisor','tow_drivers:update'),
  ('legacy_unit_manager','authority_units:read'),('legacy_unit_manager','authority_units:create'),('legacy_unit_manager','authority_units:update'),('legacy_unit_manager','provider_vehicles:read'),('legacy_unit_manager','provider_vehicles:create'),('legacy_unit_manager','provider_vehicles:update'),('legacy_unit_manager','tow_drivers:read'),('legacy_unit_manager','tow_drivers:create'),('legacy_unit_manager','tow_drivers:update'),
  ('legacy_unit_authority_manager','authority_units:read'),('legacy_unit_authority_manager','authority_units:create'),('legacy_unit_authority_manager','authority_units:update'),('legacy_unit_authority_manager','provider_vehicles:read'),('legacy_unit_authority_manager','provider_vehicles:create'),('legacy_unit_authority_manager','provider_vehicles:update'),('legacy_unit_authority_manager','tow_drivers:read'),('legacy_unit_authority_manager','tow_drivers:create'),('legacy_unit_authority_manager','tow_drivers:update'),
  ('legacy_finance','provider_vehicles:read'),('legacy_finance','tow_drivers:read'),
  ('legacy_complement_transport_authorizations','provider_vehicles:read'),('legacy_complement_transport_authorizations','provider_vehicles:create'),('legacy_complement_transport_authorizations','provider_vehicles:update')
)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM grants g JOIN roles r ON r.key=g.role_key AND r.tenant_id IS NULL JOIN permissions p ON p.key=g.permission_key
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;