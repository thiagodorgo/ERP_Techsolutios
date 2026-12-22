-- B-LEG-M06-05a — retirada física pelo arrematante (autorização, correção com outro aprovador e saída física).
-- Três tabelas NOVAS e aditivas, append-only, tenant-first, ENABLE + FORCE RLS:
--   auction_pickup_authorizations            — autorização imutável; cadeia de versões (raiz única, uma sucessora por versão).
--   auction_pickup_authorization_revocations — correção: liga a versão revogada à sucessora, com motivo, aprovador e hora.
--   auction_pickups                          — saída física; uma por processo e por ProcessExit.
-- process_exits ganha o par AUCTION_PICKUP / AUCTION_WINNER (os dois ou nenhum).
-- A chave auction:pickup_authorization_revoke nasce SÓ em permissions: zero role_permissions (concessão individual).
-- Rollback (ordem inversa, mesma transação):
--   DROP TABLE "auction_pickups"; DROP TABLE "auction_pickup_authorization_revocations"; DROP TABLE "auction_pickup_authorizations";
--   DROP FUNCTION public."auction_pickups_forbid_change"(); DROP FUNCTION public."auction_pickup_authorizations_block_mutation"();
--   DROP FUNCTION public."auction_pickup_authorization_revocations_block_mutation"();
--   ALTER TABLE "process_exits" DROP CONSTRAINT "process_exits_auction_pickup_pair_ck", DROP CONSTRAINT "process_exits_kind_ck", DROP CONSTRAINT "process_exits_destination_type_ck";
--   ALTER TABLE "process_exits" ADD CONSTRAINT "process_exits_kind_ck" CHECK ("kind" IN ('OTHER_DESTINATION', 'JUDICIAL'));
--   ALTER TABLE "process_exits" ADD CONSTRAINT "process_exits_destination_type_ck" CHECK ("destination_type" IN ('AUTHORITY', 'SAME_TENANT_YARD', 'REPAIR', 'THEFT_REPORT', 'OTHER'));
--   DELETE FROM permissions WHERE key = 'auction:pickup_authorization_revoke';

BEGIN;

ALTER TABLE "process_exits" DROP CONSTRAINT "process_exits_kind_ck";
ALTER TABLE "process_exits" ADD CONSTRAINT "process_exits_kind_ck" CHECK ("kind" IN ('OTHER_DESTINATION', 'JUDICIAL', 'AUCTION_PICKUP'));
ALTER TABLE "process_exits" DROP CONSTRAINT "process_exits_destination_type_ck";
ALTER TABLE "process_exits" ADD CONSTRAINT "process_exits_destination_type_ck" CHECK ("destination_type" IN ('AUTHORITY', 'SAME_TENANT_YARD', 'REPAIR', 'THEFT_REPORT', 'OTHER', 'AUCTION_WINNER'));
ALTER TABLE "process_exits" ADD CONSTRAINT "process_exits_auction_pickup_pair_ck" CHECK ((("kind" = 'AUCTION_PICKUP') OR ("destination_type" = 'AUCTION_WINNER')) = (kind = 'AUCTION_PICKUP' AND destination_type = 'AUCTION_WINNER'));

CREATE TABLE "auction_pickup_authorizations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "sold_round" INTEGER NOT NULL,
  "winner_party_id" UUID NOT NULL,
  "winner_role_id" UUID NOT NULL,
  "collector_party_id" UUID NOT NULL,
  "collector_role_id" UUID NOT NULL,
  "collector_relationship" TEXT,
  "authorization_document_reference" TEXT,
  "transport_snapshot" JSONB NOT NULL,
  "party_snapshot" JSONB NOT NULL,
  "restriction_alerts_snapshot" JSONB NOT NULL,
  "observation" TEXT,
  "supersedes_id" UUID,
  "authorized_at" TIMESTAMPTZ(6) NOT NULL,
  "authorized_by" UUID NOT NULL,
  "snapshot_version" INTEGER NOT NULL DEFAULT 1,
  "term_template_version" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "auction_pickup_authorizations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "auction_pickup_authorizations_sold_round_ck" CHECK ("sold_round" >= 1),
  CONSTRAINT "auction_pickup_authorizations_snapshot_version_ck" CHECK ("snapshot_version" >= 1),
  CONSTRAINT "auction_pickup_authorizations_term_template_ck" CHECK ("term_template_version" = 'auction-pickup-v1'),
  CONSTRAINT "auction_pickup_authorizations_not_self_ck" CHECK ("supersedes_id" IS NULL OR "supersedes_id" <> "id"),
  CONSTRAINT "auction_pickup_authorizations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_pickup_authorizations_tenant_id_process_id_fkey" FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_pickup_authorizations_winner_party_fkey" FOREIGN KEY ("tenant_id", "winner_party_id") REFERENCES "parties"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_pickup_authorizations_winner_role_fkey" FOREIGN KEY ("tenant_id", "winner_role_id") REFERENCES "process_party_roles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_pickup_authorizations_collector_party_fkey" FOREIGN KEY ("tenant_id", "collector_party_id") REFERENCES "parties"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_pickup_authorizations_collector_role_fkey" FOREIGN KEY ("tenant_id", "collector_role_id") REFERENCES "process_party_roles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "auction_pickup_authorizations_tenant_id_id_key" ON "auction_pickup_authorizations"("tenant_id", "id");
CREATE UNIQUE INDEX "auction_pickup_authorizations_tenant_process_id_key" ON "auction_pickup_authorizations"("tenant_id", "process_id", "id");
CREATE UNIQUE INDEX "auction_pickup_authorizations_tenant_id_supersedes_key" ON "auction_pickup_authorizations"("tenant_id", "id", "supersedes_id");
CREATE UNIQUE INDEX "auction_auth_one_root" ON "auction_pickup_authorizations"("tenant_id", "process_id") WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX "auction_auth_one_successor" ON "auction_pickup_authorizations"("tenant_id", "supersedes_id") WHERE supersedes_id IS NOT NULL;
CREATE INDEX "auction_pickup_authorizations_tenant_id_process_id_idx" ON "auction_pickup_authorizations"("tenant_id", "process_id");
ALTER TABLE "auction_pickup_authorizations" ADD CONSTRAINT "auction_pickup_authorizations_supersedes_fkey" FOREIGN KEY ("tenant_id", "process_id", "supersedes_id") REFERENCES "auction_pickup_authorizations"("tenant_id", "process_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE "auction_pickup_authorization_revocations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "revoked_authorization_id" UUID NOT NULL,
  "replacement_authorization_id" UUID NOT NULL,
  "reason" TEXT NOT NULL,
  "revoked_by" UUID NOT NULL,
  "revoked_at" TIMESTAMPTZ(6) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "auction_pickup_authorization_revocations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "auction_pickup_authorization_revocations_reason_ck" CHECK (length(btrim(reason)) > 0),
  CONSTRAINT "auction_pickup_authorization_revocations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_pickup_authorization_revocations_process_fkey" FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_pickup_authorization_revocations_revoked_fkey" FOREIGN KEY ("tenant_id", "process_id", "revoked_authorization_id") REFERENCES "auction_pickup_authorizations"("tenant_id", "process_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "auction_pickup_authorization_revocations_replacement_fkey" FOREIGN KEY ("tenant_id", "process_id", "replacement_authorization_id") REFERENCES "auction_pickup_authorizations"("tenant_id", "process_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "auction_pickup_authorization_revocations_pair_fkey" FOREIGN KEY ("tenant_id", "replacement_authorization_id", "revoked_authorization_id") REFERENCES "auction_pickup_authorizations"("tenant_id", "id", "supersedes_id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX "auction_pickup_authorization_revocations_tenant_id_id_key" ON "auction_pickup_authorization_revocations"("tenant_id", "id");
CREATE UNIQUE INDEX "auction_pickup_authorization_revocations_revoked_key" ON "auction_pickup_authorization_revocations"("tenant_id", "revoked_authorization_id");
CREATE UNIQUE INDEX "auction_pickup_authorization_revocations_replacement_key" ON "auction_pickup_authorization_revocations"("tenant_id", "replacement_authorization_id");
CREATE INDEX "auction_pickup_authorization_revocations_tenant_process_idx" ON "auction_pickup_authorization_revocations"("tenant_id", "process_id");

CREATE TABLE "auction_pickups" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "authorization_id" UUID NOT NULL,
  "process_exit_id" UUID NOT NULL,
  "picked_up_by_party_id" UUID NOT NULL,
  "picked_up_at" TIMESTAMPTZ(6) NOT NULL,
  "recorded_by" UUID NOT NULL,
  "snapshot_version" INTEGER NOT NULL DEFAULT 1,
  "term_template_version" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "auction_pickups_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "auction_pickups_term_template_ck" CHECK ("term_template_version" = 'auction-pickup-v1'),
  CONSTRAINT "auction_pickups_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_pickups_process_fkey" FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_pickups_authorization_fkey" FOREIGN KEY ("tenant_id", "process_id", "authorization_id") REFERENCES "auction_pickup_authorizations"("tenant_id", "process_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "auction_pickups_process_exit_fkey" FOREIGN KEY ("tenant_id", "process_exit_id") REFERENCES "process_exits"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "auction_pickups_party_fkey" FOREIGN KEY ("tenant_id", "picked_up_by_party_id") REFERENCES "parties"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "auction_pickups_tenant_id_id_key" ON "auction_pickups"("tenant_id", "id");
CREATE UNIQUE INDEX "auction_pickups_tenant_process_key" ON "auction_pickups"("tenant_id", "process_id");
CREATE UNIQUE INDEX "auction_pickups_tenant_process_exit_key" ON "auction_pickups"("tenant_id", "process_exit_id");
CREATE INDEX "auction_pickups_tenant_id_authorization_id_idx" ON "auction_pickups"("tenant_id", "authorization_id");

CREATE OR REPLACE FUNCTION public."auction_pickup_authorizations_block_mutation"() RETURNS trigger LANGUAGE plpgsql AS $auction_auth_immut$ BEGIN RAISE EXCEPTION 'auction_pickup_authorizations is append-only: % is forbidden.', TG_OP USING ERRCODE = 'restrict_violation'; END; $auction_auth_immut$;
CREATE TRIGGER "auction_pickup_authorizations_block_mutation"
  BEFORE UPDATE OR DELETE ON "auction_pickup_authorizations"
  FOR EACH ROW EXECUTE FUNCTION public."auction_pickup_authorizations_block_mutation"();

CREATE OR REPLACE FUNCTION public."auction_pickup_authorization_revocations_block_mutation"() RETURNS trigger LANGUAGE plpgsql AS $auction_rev_immut$ BEGIN RAISE EXCEPTION 'auction_pickup_authorization_revocations is append-only: % is forbidden.', TG_OP USING ERRCODE = 'restrict_violation'; END; $auction_rev_immut$;
CREATE TRIGGER "auction_pickup_authorization_revocations_block_mutation"
  BEFORE UPDATE OR DELETE ON "auction_pickup_authorization_revocations"
  FOR EACH ROW EXECUTE FUNCTION public."auction_pickup_authorization_revocations_block_mutation"();

CREATE OR REPLACE FUNCTION public."auction_pickups_forbid_change"() RETURNS trigger LANGUAGE plpgsql AS $auction_pickup_immut$ BEGIN RAISE EXCEPTION 'auction_pickups is append-only: % is forbidden.', TG_OP USING ERRCODE = 'restrict_violation'; END; $auction_pickup_immut$;
CREATE TRIGGER "auction_pickups_block_mutation"
  BEFORE UPDATE OR DELETE ON "auction_pickups"
  FOR EACH ROW EXECUTE FUNCTION public."auction_pickups_forbid_change"();

ALTER TABLE "auction_pickup_authorizations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "auction_pickup_authorizations" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "auction_pickup_authorizations_tenant_isolation" ON "auction_pickup_authorizations";
CREATE POLICY "auction_pickup_authorizations_tenant_isolation" ON "auction_pickup_authorizations"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "auction_pickup_authorization_revocations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "auction_pickup_authorization_revocations" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "auction_pickup_authorization_revocations_tenant_isolation" ON "auction_pickup_authorization_revocations";
CREATE POLICY "auction_pickup_authorization_revocations_tenant_isolation" ON "auction_pickup_authorization_revocations"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "auction_pickups" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "auction_pickups" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "auction_pickups_tenant_isolation" ON "auction_pickups";
CREATE POLICY "auction_pickups_tenant_isolation" ON "auction_pickups"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

INSERT INTO permissions (key, description)
VALUES ('auction:pickup_authorization_revoke', 'Corrigir autorização de retirada de leilão.')
ON CONFLICT (key) DO UPDATE SET description = EXCLUDED.description;

COMMIT;
