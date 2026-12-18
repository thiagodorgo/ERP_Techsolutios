-- B-LEG-M05-05 F2 — perfil de repasse do pátio (versão publicada e imutável) e a regra DRAFT
-- que a importação pendura no perfil. O perfil PLATFORM_ACCOUNT exige soma exata de 100.000000;
-- CARD_MACHINE_MANUAL exige zero partes. As duas regras vivem no gatilho de restrição deferido,
-- conferido no COMMIT (E-1155-04 + EM-0950.6): a publicação grava versão e partes em ordem qualquer
-- na mesma transação e só o fim da transação pode atestar a soma.
BEGIN;

CREATE TABLE "yard_payout_profiles" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "yard_id" UUID NOT NULL,
  "receipt_mode" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "version" INTEGER NOT NULL DEFAULT 0,
  "created_by" UUID NOT NULL,
  "updated_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "yard_payout_profiles_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "yard_payout_profiles_receipt_mode_check"
    CHECK ("receipt_mode" IN ('PLATFORM_ACCOUNT', 'CARD_MACHINE_MANUAL')),
  CONSTRAINT "yard_payout_profiles_status_check"
    CHECK ("status" IN ('DRAFT', 'ACTIVE', 'ARCHIVED')),
  CONSTRAINT "yard_payout_profiles_version_check"
    CHECK ("version" >= 0 AND ("status" <> 'ACTIVE' OR "version" > 0)),
  CONSTRAINT "yard_payout_profiles_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "yard_payout_profiles_tenant_yard_fkey"
    FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "yard_payout_profiles_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "yard_payout_profiles_tenant_yard_id_key" UNIQUE ("tenant_id", "yard_id", "id")
);

CREATE INDEX "yard_payout_profiles_tenant_yard_status_idx"
  ON "yard_payout_profiles" ("tenant_id", "yard_id", "status");

-- Uma única versão ACTIVE por pátio; a publicação arquiva a anterior e insere a nova na mesma transação.
CREATE UNIQUE INDEX "yard_payout_profiles_active_yard_key"
  ON "yard_payout_profiles" ("tenant_id", "yard_id")
  WHERE "status" = 'ACTIVE';

CREATE TABLE "yard_payout_profile_shares" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "profile_id" UUID NOT NULL,
  "recipient_id" UUID NOT NULL,
  "percentage" DECIMAL(9,6) NOT NULL,
  "entered_profile_at" TIMESTAMPTZ(6) NOT NULL,
  "entry_seq" BIGINT NOT NULL,
  CONSTRAINT "yard_payout_profile_shares_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "yard_payout_profile_shares_percentage_check"
    CHECK ("percentage" > 0 AND "percentage" <= 100),
  CONSTRAINT "yard_payout_profile_shares_entry_seq_check"
    CHECK ("entry_seq" > 0),
  CONSTRAINT "yard_payout_profile_shares_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "yard_payout_profile_shares_tenant_profile_fkey"
    FOREIGN KEY ("tenant_id", "profile_id") REFERENCES "yard_payout_profiles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "yard_payout_profile_shares_tenant_recipient_fkey"
    FOREIGN KEY ("tenant_id", "recipient_id") REFERENCES "payout_recipients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "yard_payout_profile_shares_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "yard_payout_profile_shares_tenant_profile_seq_key" UNIQUE ("tenant_id", "profile_id", "entry_seq"),
  CONSTRAINT "yard_payout_profile_shares_tenant_profile_recipient_key" UNIQUE ("tenant_id", "profile_id", "recipient_id")
);

CREATE INDEX "yard_payout_profile_shares_tenant_profile_idx"
  ON "yard_payout_profile_shares" ("tenant_id", "profile_id");

-- Regra DRAFT que aponta para o perfil em vez de um recebedor direto: recipient/percentage viram
-- opcionais e um CHECK XOR obriga exatamente uma das duas formas (perfil OU recebedor+parte).
ALTER TABLE "payout_rules" ADD COLUMN "profile_id" UUID;

ALTER TABLE "payout_rules" ALTER COLUMN "recipient_id" DROP NOT NULL;

ALTER TABLE "payout_rules" ALTER COLUMN "percentage" DROP NOT NULL;

ALTER TABLE "payout_rules"
  ADD CONSTRAINT "payout_rules_profile_xor_recipient_check"
  CHECK (
    ("profile_id" IS NOT NULL AND "recipient_id" IS NULL AND "percentage" IS NULL)
    OR
    ("profile_id" IS NULL AND "recipient_id" IS NOT NULL AND "percentage" IS NOT NULL)
  );

ALTER TABLE "payout_rules"
  ADD CONSTRAINT "payout_rules_tenant_yard_profile_fkey"
  FOREIGN KEY ("tenant_id", "yard_id", "profile_id")
  REFERENCES "yard_payout_profiles"("tenant_id", "yard_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "payout_rules_tenant_profile_idx"
  ON "payout_rules" ("tenant_id", "profile_id");

-- A regra por perfil não tem recebedor direto: a guarda de ativação do B-LEG-M05-01 passa a conferir, para ela, o
-- perfil ACTIVE do mesmo pátio em PLATFORM_ACCOUNT e TODAS as partes em recebedor ACTIVE do pátio com conta confirmada
-- (E-1155-04: "ativação valida todas as contas/partes"). A regra singleton continua com o corpo de antes, sem mudança.
CREATE OR REPLACE FUNCTION "payout_rules_guard_eligible_recipient"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  recipient_status TEXT;
  recipient_account TEXT;
  recipient_confirmed_at TIMESTAMPTZ;
BEGIN
  IF NEW."status" <> 'ACTIVE' THEN
    RETURN NEW;
  END IF;
  IF NEW."profile_id" IS NOT NULL THEN
    IF NOT EXISTS (
        SELECT 1 FROM "yard_payout_profiles" p
         WHERE p."tenant_id" = NEW."tenant_id" AND p."yard_id" = NEW."yard_id" AND p."id" = NEW."profile_id"
           AND p."status" = 'ACTIVE' AND p."receipt_mode" = 'PLATFORM_ACCOUNT')
      OR NOT EXISTS (
        SELECT 1 FROM "yard_payout_profile_shares" s
         WHERE s."tenant_id" = NEW."tenant_id" AND s."profile_id" = NEW."profile_id")
      OR EXISTS (
        SELECT 1 FROM "yard_payout_profile_shares" s
          LEFT JOIN "payout_recipients" r
            ON r."tenant_id" = s."tenant_id" AND r."id" = s."recipient_id" AND r."yard_id" = NEW."yard_id"
         WHERE s."tenant_id" = NEW."tenant_id" AND s."profile_id" = NEW."profile_id"
           AND (r."id" IS NULL OR r."status" IS DISTINCT FROM 'ACTIVE'
             OR r."payment_account_ref" IS NULL OR r."account_confirmed_at" IS NULL)) THEN
      RAISE EXCEPTION 'payout_recipient_not_eligible' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  SELECT "status", "payment_account_ref", "account_confirmed_at"
    INTO recipient_status, recipient_account, recipient_confirmed_at
    FROM "payout_recipients"
    WHERE "tenant_id" = NEW."tenant_id"
      AND "yard_id" = NEW."yard_id"
      AND "id" = NEW."recipient_id";
  IF recipient_status IS DISTINCT FROM 'ACTIVE'
    OR recipient_account IS NULL
    OR recipient_confirmed_at IS NULL THEN
    RAISE EXCEPTION 'payout_recipient_not_eligible' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;


ALTER TABLE "yard_payout_profiles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "yard_payout_profiles" FORCE ROW LEVEL SECURITY;
CREATE POLICY "yard_payout_profiles_tenant_isolation" ON "yard_payout_profiles"
  USING ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid)
  WITH CHECK ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid);

ALTER TABLE "yard_payout_profile_shares" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "yard_payout_profile_shares" FORCE ROW LEVEL SECURITY;
CREATE POLICY "yard_payout_profile_shares_tenant_isolation" ON "yard_payout_profile_shares"
  USING ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid)
  WITH CHECK ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid);

-- Versão publicada é imutável: só a transição ACTIVE -> ARCHIVED muda alguma coisa, e o conteúdo nunca.
CREATE FUNCTION "yard_payout_profiles_guard_immutable"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT (OLD."status" = 'ACTIVE' AND NEW."status" = 'ARCHIVED') THEN
    RAISE EXCEPTION 'yard_payout_profile_status_transition_invalid' USING ERRCODE = '23514';
  END IF;
  IF ROW(
    NEW."id", NEW."tenant_id", NEW."yard_id", NEW."receipt_mode", NEW."version",
    NEW."created_by", NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."id", OLD."tenant_id", OLD."yard_id", OLD."receipt_mode", OLD."version",
    OLD."created_by", OLD."created_at"
  ) THEN
    RAISE EXCEPTION 'yard_payout_profile_content_is_immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "yard_payout_profiles_immutable_trigger"
BEFORE UPDATE ON "yard_payout_profiles"
FOR EACH ROW EXECUTE FUNCTION "yard_payout_profiles_guard_immutable"();

-- Parte publicada é imutável: nunca UPDATE, nunca DELETE.
CREATE FUNCTION "yard_payout_profile_shares_guard_immutable"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'yard_payout_profile_share_is_immutable' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER "yard_payout_profile_shares_no_update_trigger"
BEFORE UPDATE ON "yard_payout_profile_shares"
FOR EACH ROW EXECUTE FUNCTION "yard_payout_profile_shares_guard_immutable"();

CREATE TRIGGER "yard_payout_profile_shares_no_delete_trigger"
BEFORE DELETE ON "yard_payout_profile_shares"
FOR EACH ROW EXECUTE FUNCTION "yard_payout_profile_shares_guard_immutable"();

-- Sem DELETE físico de perfil: a versão sai de cena por status, nunca some da tabela.
CREATE TRIGGER "yard_payout_profiles_no_delete_trigger"
BEFORE DELETE ON "yard_payout_profiles"
FOR EACH ROW EXECUTE FUNCTION "payout_guard_no_physical_delete"();

-- Soma condicional no COMMIT: PLATFORM_ACCOUNT exige 100.000000 exato; CARD_MACHINE_MANUAL exige
-- zero partes. Só perfis ACTIVE entram na conta; a versão arquivada não participa.
CREATE FUNCTION "yard_payout_profiles_guard_share_sum"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  target RECORD;
  parts_sum DECIMAL(9,6);
  parts_count BIGINT;
BEGIN
  FOR target IN
    SELECT "id", "tenant_id", "receipt_mode"
    FROM "yard_payout_profiles"
    WHERE "status" = 'ACTIVE'
  LOOP
    SELECT COALESCE(SUM("percentage"), 0), COUNT(*)
      INTO parts_sum, parts_count
      FROM "yard_payout_profile_shares"
      WHERE "tenant_id" = target."tenant_id" AND "profile_id" = target."id";
    IF target."receipt_mode" = 'PLATFORM_ACCOUNT' THEN
      IF parts_sum IS DISTINCT FROM 100.000000 OR parts_count = 0 THEN
        RAISE EXCEPTION 'yard_payout_profile_platform_must_sum_100' USING ERRCODE = '23514';
      END IF;
    ELSIF target."receipt_mode" = 'CARD_MACHINE_MANUAL' THEN
      IF parts_count <> 0 THEN
        RAISE EXCEPTION 'yard_payout_profile_card_machine_must_have_no_shares' USING ERRCODE = '23514';
      END IF;
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "yard_payout_profile_shares_sum_trigger"
AFTER INSERT OR UPDATE OR DELETE ON "yard_payout_profile_shares"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "yard_payout_profiles_guard_share_sum"();

CREATE CONSTRAINT TRIGGER "yard_payout_profiles_sum_trigger"
AFTER INSERT OR UPDATE ON "yard_payout_profiles"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "yard_payout_profiles_guard_share_sum"();

COMMIT;
