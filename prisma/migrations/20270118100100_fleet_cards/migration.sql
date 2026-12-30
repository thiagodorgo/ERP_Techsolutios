-- B-FROTA-INTERLIGADA F3 — cartão da frota: apelido, operadora, dia de fechamento e dia de vencimento.
-- O número do cartão nunca é guardado: só até 4 últimos dígitos, e o banco recusa sequência longa no apelido e na operadora.
-- Volta (mesma transação):
--   DROP INDEX "fuel_logs_tenant_id_fleet_card_id_payment_due_date_idx";
--   ALTER TABLE "fuel_logs" DROP CONSTRAINT "fuel_logs_fleet_card_mode_check";
--   ALTER TABLE "fuel_logs" DROP CONSTRAINT "fuel_logs_tenant_id_fleet_card_id_fkey";
--   ALTER TABLE "fuel_logs" DROP COLUMN "fleet_card_id";
--   DROP TABLE "fleet_cards";
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE "fleet_cards" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "label" TEXT NOT NULL,
  "label_key" TEXT NOT NULL,
  "operator_name" TEXT NOT NULL,
  "last_digits" TEXT,
  "closing_day" INTEGER NOT NULL,
  "due_day" INTEGER NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_by" UUID,
  "updated_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fleet_cards_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fleet_cards_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "fleet_cards_text_check" CHECK (btrim("label") <> '' AND btrim("operator_name") <> '' AND "label_key" = lower(btrim("label"))),
  CONSTRAINT "fleet_cards_last_digits_check" CHECK ("last_digits" ~ '^[0-9]{1,4}$'),
  CONSTRAINT "fleet_cards_no_number_check" CHECK (
    length(regexp_replace("label" || ' ' || "operator_name", '[^0-9]', '', 'g')) < 9
  ),
  CONSTRAINT "fleet_cards_days_check" CHECK ("closing_day" BETWEEN 1 AND 31 AND "due_day" BETWEEN 1 AND 31)
);

CREATE UNIQUE INDEX "fleet_cards_tenant_id_id_key" ON "fleet_cards" ("tenant_id", "id");
CREATE UNIQUE INDEX "fleet_cards_tenant_id_label_key_key" ON "fleet_cards" ("tenant_id", "label_key");

ALTER TABLE "fleet_cards" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fleet_cards" FORCE ROW LEVEL SECURITY;
CREATE POLICY "fleet_cards_tenant_isolation" ON "fleet_cards"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

-- Abastecimento antigo no cartão continua sem vínculo; vínculo só existe com a forma de pagamento "cartão da frota".
ALTER TABLE "fuel_logs" ADD COLUMN "fleet_card_id" UUID;
ALTER TABLE "fuel_logs" ADD CONSTRAINT "fuel_logs_tenant_id_fleet_card_id_fkey"
  FOREIGN KEY ("tenant_id", "fleet_card_id") REFERENCES "fleet_cards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fuel_logs" ADD CONSTRAINT "fuel_logs_fleet_card_mode_check"
  CHECK ("fleet_card_id" IS NULL OR ("payment_mode" = 'fleet_card' AND "payment_due_date" IS NOT NULL));
CREATE INDEX "fuel_logs_tenant_id_fleet_card_id_payment_due_date_idx"
  ON "fuel_logs" ("tenant_id", "fleet_card_id", "payment_due_date");

COMMIT;
