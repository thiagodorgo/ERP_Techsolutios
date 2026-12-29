
BEGIN;

ALTER TABLE "process_party_roles"
  ADD CONSTRAINT "process_party_roles_tenant_process_id_key" UNIQUE ("tenant_id", "process_id", "id");

ALTER TABLE "impound_payment_intents"
  ADD COLUMN "public_principal_id" UUID,
  ADD CONSTRAINT "impound_payment_intents_public_principal_fkey"
    FOREIGN KEY ("tenant_id", "process_id", "public_principal_id")
    REFERENCES "process_party_roles" ("tenant_id", "process_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "impound_payment_intents_public_author_chk"
    CHECK ("public_principal_id" IS NULL OR ("created_by" IS NULL AND "client_action_id" IS NOT NULL));

CREATE UNIQUE INDEX "impound_payment_intents_public_action_key"
  ON "impound_payment_intents" ("tenant_id", "process_id", "public_principal_id", "client_action_id")
  WHERE "public_principal_id" IS NOT NULL;

ALTER TABLE "impound_payment_intents"
  ADD CONSTRAINT "impound_payment_intents_public_author_key" UNIQUE ("tenant_id", "id", "process_id", "public_principal_id");

ALTER TABLE "impound_manual_settlements"
  ALTER COLUMN "actor_user_id" DROP NOT NULL,
  ALTER COLUMN "created_by" DROP NOT NULL,
  ADD COLUMN "public_principal_id" UUID,
  ADD CONSTRAINT "impound_manual_settlements_public_author_fkey"
    FOREIGN KEY ("tenant_id", "payment_intent_id", "process_id", "public_principal_id")
    REFERENCES "impound_payment_intents" ("tenant_id", "id", "process_id", "public_principal_id")
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "impound_manual_settlements_author_chk" CHECK (
    ("public_principal_id" IS NULL AND "actor_user_id" IS NOT NULL AND "created_by" IS NOT NULL)
    OR ("public_principal_id" IS NOT NULL AND "actor_user_id" IS NULL AND "created_by" IS NULL
      AND "origin" = 'online' AND "payment_intent_id" IS NOT NULL)
  );

COMMIT;
