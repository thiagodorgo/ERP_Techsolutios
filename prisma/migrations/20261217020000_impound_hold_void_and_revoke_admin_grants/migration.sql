-- B-LEG-M01-05a: bloqueio documentado, anulação lógica e reconciliação dos grants de fábrica.
-- Rollback manual: preservar atos; para voltar a versão, restaurar os pares nominais de
-- role_permissions a partir do backup anterior à migração. Nunca apagar ato de negócio.
BEGIN;

ALTER TABLE "impound_processes" ADD COLUMN "voided_at" TIMESTAMPTZ(6);

CREATE TABLE "impound_holds" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "origin_status" TEXT NOT NULL,
  "foundation" TEXT NOT NULL,
  "activated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "released_at" TIMESTAMPTZ(6),
  "release_document_reference" TEXT,
  "release_reason" TEXT,
  "created_by" UUID NOT NULL,
  "released_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "impound_holds_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "impound_holds_foundation_present_chk" CHECK (btrim("foundation") <> ''),
  CONSTRAINT "impound_holds_release_shape_chk" CHECK (
    ("released_at" IS NULL AND "released_by" IS NULL AND "release_document_reference" IS NULL AND "release_reason" IS NULL)
    OR ("released_at" IS NOT NULL AND "released_by" IS NOT NULL
      AND "release_document_reference" IS NOT NULL AND btrim("release_document_reference") <> ''
      AND "release_reason" IS NOT NULL AND btrim("release_reason") <> '')
  )
);
CREATE UNIQUE INDEX "impound_holds_tenant_id_id_key" ON "impound_holds"("tenant_id", "id");
CREATE UNIQUE INDEX "impound_holds_one_active_per_process_key" ON "impound_holds"("tenant_id", "process_id") WHERE "released_at" IS NULL;
CREATE INDEX "impound_holds_tenant_id_process_id_released_at_idx" ON "impound_holds"("tenant_id", "process_id", "released_at");
ALTER TABLE "impound_holds" ADD CONSTRAINT "impound_holds_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_holds" ADD CONSTRAINT "impound_holds_tenant_id_process_id_fkey"
  FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "impound_void_actions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "actor_id" UUID NOT NULL,
  "client_action_id" UUID NOT NULL,
  "request_hash" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "occurred_at" TIMESTAMPTZ(6) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "impound_void_actions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "impound_void_actions_reason_present_chk" CHECK (btrim("reason") <> ''),
  CONSTRAINT "impound_void_actions_request_hash_chk" CHECK ("request_hash" ~ '^[a-f0-9]{64}$')
);
CREATE UNIQUE INDEX "impound_void_actions_tenant_id_id_key" ON "impound_void_actions"("tenant_id", "id");
CREATE UNIQUE INDEX "impound_void_actions_tenant_id_process_id_key" ON "impound_void_actions"("tenant_id", "process_id");
CREATE UNIQUE INDEX "impound_void_actions_tenant_actor_action_key" ON "impound_void_actions"("tenant_id", "actor_id", "client_action_id");
CREATE INDEX "impound_void_actions_tenant_id_actor_id_client_action_id_idx" ON "impound_void_actions"("tenant_id", "actor_id", "client_action_id");
ALTER TABLE "impound_void_actions" ADD CONSTRAINT "impound_void_actions_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_void_actions" ADD CONSTRAINT "impound_void_actions_tenant_id_process_id_fkey"
  FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION impound_void_actions_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'impound_void_actions is append-only: % is forbidden', TG_OP USING ERRCODE = 'restrict_violation';
END;
$$;
CREATE TRIGGER "impound_void_actions_block_mutation" BEFORE UPDATE OR DELETE ON "impound_void_actions"
  FOR EACH ROW EXECUTE FUNCTION impound_void_actions_block_mutation();

ALTER TABLE "impound_holds" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "impound_holds" FORCE ROW LEVEL SECURITY;
CREATE POLICY "impound_holds_tenant_isolation" ON "impound_holds"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER TABLE "impound_void_actions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "impound_void_actions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "impound_void_actions_tenant_isolation" ON "impound_void_actions"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

INSERT INTO "permissions" ("key", "description") VALUES
  ('impound:hold', 'Registrar e levantar bloqueio documentado de custódia ou saída.')
ON CONFLICT ("key") DO NOTHING;
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id" FROM "roles" r CROSS JOIN "permissions" p
WHERE r."tenant_id" IS NULL AND p."key" = 'impound:hold'
  AND r."key" IN ('manager', 'legacy_yard_supervisor', 'legacy_unit_manager', 'legacy_unit_authority_manager')
ON CONFLICT ("role_id", "permission_id") DO NOTHING;

-- Exceção estrita aprovada pela E1.1: remove SOMENTE seis pares de grants globais
-- antigos. Não altera papel, permissão, grant individual, ato, auditoria ou dinheiro.
DELETE FROM "role_permissions" rp USING "roles" r, "permissions" p
WHERE rp."role_id" = r."id" AND rp."permission_id" = p."id"
  AND r."tenant_id" IS NULL
  AND r."key" IN ('super_admin', 'platform_admin', 'tenant_admin')
  AND p."key" IN ('impound:void', 'release:revert');

COMMIT;
