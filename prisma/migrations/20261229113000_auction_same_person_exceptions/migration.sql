-- B-GRV-LEILAO-SEGREGACAO F4. Registro aditivo e imutável da exceção do gestor de grupo.
-- Rollback (na mesma transação):
--   DROP TABLE "auction_same_person_exceptions";
--   DROP FUNCTION public."auction_same_person_exceptions_forbid_change"();
BEGIN;
CREATE TABLE "auction_same_person_exceptions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "sold_round" INTEGER NOT NULL,
  "act" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "actor_id" UUID NOT NULL,
  "authorization_id" UUID,
  "occurred_at" TIMESTAMPTZ(6) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "auction_same_person_exceptions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "auction_same_person_exceptions_round_ck" CHECK ("sold_round" >= 1),
  CONSTRAINT "auction_same_person_exceptions_act_ck" CHECK ("act" IN ('PAYMENT_CONFIRMATION', 'PICKUP_AUTHORIZATION', 'PICKUP', 'PICKUP_AUTHORIZATION_REPLACEMENT')),
  CONSTRAINT "auction_same_person_exceptions_reason_ck" CHECK (char_length(btrim("reason")) BETWEEN 3 AND 500),
  CONSTRAINT "auction_same_person_exceptions_authorization_ck" CHECK (("act" = 'PICKUP_AUTHORIZATION_REPLACEMENT') = ("authorization_id" IS NOT NULL)),
  CONSTRAINT "auction_same_person_exceptions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_same_person_exceptions_process_fkey" FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_same_person_exceptions_actor_fkey" FOREIGN KEY ("tenant_id", "actor_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_same_person_exceptions_authorization_fkey" FOREIGN KEY ("tenant_id", "authorization_id") REFERENCES "auction_pickup_authorizations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "auction_same_person_exceptions_tenant_id_id_key" ON "auction_same_person_exceptions"("tenant_id", "id");
CREATE UNIQUE INDEX "auction_same_person_exceptions_act_key" ON "auction_same_person_exceptions"("tenant_id", "process_id", "sold_round", "act") WHERE "act" <> 'PICKUP_AUTHORIZATION_REPLACEMENT';
CREATE UNIQUE INDEX "auction_same_person_exceptions_authorization_key" ON "auction_same_person_exceptions"("tenant_id", "authorization_id") WHERE "act" = 'PICKUP_AUTHORIZATION_REPLACEMENT';
CREATE FUNCTION public."auction_same_person_exceptions_forbid_change"() RETURNS trigger LANGUAGE plpgsql AS $auction_exception_immut$
BEGIN
  RAISE EXCEPTION 'auction_same_person_exceptions is append-only: % is forbidden.', TG_OP USING ERRCODE = 'restrict_violation';
END;
$auction_exception_immut$;
CREATE TRIGGER "auction_same_person_exceptions_block_mutation" BEFORE UPDATE OR DELETE ON "auction_same_person_exceptions"
  FOR EACH ROW EXECUTE FUNCTION public."auction_same_person_exceptions_forbid_change"();
ALTER TABLE "auction_same_person_exceptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "auction_same_person_exceptions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "auction_same_person_exceptions_tenant_isolation" ON "auction_same_person_exceptions"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
COMMIT;
