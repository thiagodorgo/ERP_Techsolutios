BEGIN;

-- GRAVE-1 (d15din): a margem da plataforma tem fonte única em "platform_payout_share_rates" (a taxa que o
-- administrador da plataforma cria, aprova em contrato e ativa pela API montada). O gatilho "payout_charge_facts"
-- deixa de ler "payout_platform_margin_rules" e passa a ler a taxa ativa vigente no momento da cobrança. A recusa
-- de cobrança sem taxa vigente continua na aplicação (platform_margin_not_configured, e9606d1b2); aqui a taxa ausente
-- continua produzindo margem 0 apenas para o fato coincidir com a recusa, nunca cobrando margem inventada.
CREATE OR REPLACE FUNCTION "payout_charge_facts"(target_tenant uuid, target_intent uuid)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  source_process uuid;
  source_yard uuid;
  source_intent "impound_payment_intents"%ROWTYPE;
  active_yard boolean;
  business_at timestamptz;
  invoice_rate numeric;
  tenant_municipal_rate numeric;
  yard_municipal_rate numeric;
  margin_rate numeric;
  candidate_margin_rate numeric;
BEGIN
  SELECT p."id", p."yard_id" INTO source_process, source_yard
  FROM "impound_payment_intents" i
  JOIN "impound_processes" p ON p."tenant_id" = i."tenant_id" AND p."id" = i."process_id"
  WHERE i."tenant_id" = target_tenant AND i."id" = target_intent
  FOR SHARE OF p;

  SELECT i.* INTO source_intent
  FROM "impound_payment_intents" i
  WHERE i."tenant_id" = target_tenant AND i."id" = target_intent AND i."process_id" = source_process
  FOR SHARE OF i;
  IF NOT FOUND OR source_intent."status" <> 'pending' OR source_intent."paid_amount" <> 0 THEN
    RAISE EXCEPTION 'payout_intent_not_reservable' USING ERRCODE = '23514';
  END IF;

  SELECT y."active" INTO active_yard FROM "yards" y
  WHERE y."tenant_id" = target_tenant AND y."id" = source_yard
  FOR SHARE OF y;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payout_charge_yard_missing' USING ERRCODE = '23514';
  END IF;

  business_at := date_trunc('milliseconds', source_intent."created_at");
  SELECT s."invoice_tax_rate", s."municipal_tax_rate" INTO invoice_rate, tenant_municipal_rate
  FROM "tenant_payout_settings" s
  WHERE s."tenant_id" = target_tenant
    AND date_trunc('milliseconds', s."valid_from") <= business_at
    AND (s."valid_to" IS NULL OR business_at < date_trunc('milliseconds', s."valid_to"))
  FOR SHARE OF s;

  SELECT s."municipal_tax_rate" INTO yard_municipal_rate
  FROM "yard_payout_tax_settings" s
  WHERE s."tenant_id" = target_tenant AND s."yard_id" = source_yard
    AND date_trunc('milliseconds', s."valid_from") <= business_at
    AND (s."valid_to" IS NULL OR business_at < date_trunc('milliseconds', s."valid_to"))
  FOR SHARE OF s;

  FOR candidate_margin_rate IN
    SELECT s."rate_percent" FROM "platform_payout_share_rates" s
    WHERE s."tenant_id" = target_tenant AND s."status" = 'ACTIVE'
      AND s."effective_from" IS NOT NULL
      AND date_trunc('milliseconds', s."effective_from") <= business_at
      AND (s."effective_to" IS NULL OR business_at < date_trunc('milliseconds', s."effective_to"))
    LIMIT 2 FOR SHARE OF s
  LOOP
    IF margin_rate IS NOT NULL THEN
      RAISE EXCEPTION 'platform_margin_ambiguous' USING ERRCODE = '23514';
    END IF;
    margin_rate := candidate_margin_rate;
  END LOOP;

  RETURN jsonb_build_object(
    'process_id', source_process,
    'yard_id', source_yard,
    'service_due_amount', source_intent."amount",
    'rule_business_at', business_at,
    'yard_active', active_yard,
    'tax_invoice_amount', ROUND(source_intent."amount" * COALESCE(invoice_rate, 0) / 100, 2),
    'tax_municipal_amount', ROUND(source_intent."amount" * COALESCE(yard_municipal_rate, tenant_municipal_rate, 0) / 100, 2),
    'platform_margin_amount', ROUND(source_intent."amount" * COALESCE(margin_rate, 0) / 100, 2)
  );
END;
$$;

COMMIT;

-- ROLLBACK (volta escrita): restaura a leitura antiga de "payout_platform_margin_rules".
-- BEGIN;
-- CREATE OR REPLACE FUNCTION "payout_charge_facts"(target_tenant uuid, target_intent uuid)
-- RETURNS jsonb LANGUAGE plpgsql AS $$
-- DECLARE
--   source_process uuid;
--   source_yard uuid;
--   source_intent "impound_payment_intents"%ROWTYPE;
--   active_yard boolean;
--   business_at timestamptz;
--   invoice_rate numeric;
--   tenant_municipal_rate numeric;
--   yard_municipal_rate numeric;
--   margin_rate numeric;
--   candidate_margin_rate numeric;
-- BEGIN
--   SELECT p."id", p."yard_id" INTO source_process, source_yard
--   FROM "impound_payment_intents" i
--   JOIN "impound_processes" p ON p."tenant_id" = i."tenant_id" AND p."id" = i."process_id"
--   WHERE i."tenant_id" = target_tenant AND i."id" = target_intent
--   FOR SHARE OF p;
--   SELECT i.* INTO source_intent
--   FROM "impound_payment_intents" i
--   WHERE i."tenant_id" = target_tenant AND i."id" = target_intent AND i."process_id" = source_process
--   FOR SHARE OF i;
--   IF NOT FOUND OR source_intent."status" <> 'pending' OR source_intent."paid_amount" <> 0 THEN
--     RAISE EXCEPTION 'payout_intent_not_reservable' USING ERRCODE = '23514';
--   END IF;
--   SELECT y."active" INTO active_yard FROM "yards" y
--   WHERE y."tenant_id" = target_tenant AND y."id" = source_yard
--   FOR SHARE OF y;
--   IF NOT FOUND THEN
--     RAISE EXCEPTION 'payout_charge_yard_missing' USING ERRCODE = '23514';
--   END IF;
--   business_at := date_trunc('milliseconds', source_intent."created_at");
--   SELECT s."invoice_tax_rate", s."municipal_tax_rate" INTO invoice_rate, tenant_municipal_rate
--   FROM "tenant_payout_settings" s
--   WHERE s."tenant_id" = target_tenant
--     AND date_trunc('milliseconds', s."valid_from") <= business_at
--     AND (s."valid_to" IS NULL OR business_at < date_trunc('milliseconds', s."valid_to"))
--   FOR SHARE OF s;
--   SELECT s."municipal_tax_rate" INTO yard_municipal_rate
--   FROM "yard_payout_tax_settings" s
--   WHERE s."tenant_id" = target_tenant AND s."yard_id" = source_yard
--     AND date_trunc('milliseconds', s."valid_from") <= business_at
--     AND (s."valid_to" IS NULL OR business_at < date_trunc('milliseconds', s."valid_to"))
--   FOR SHARE OF s;
--   FOR candidate_margin_rate IN
--     SELECT m."percentage" FROM "payout_platform_margin_rules" m
--     WHERE m."tenant_id" = target_tenant AND m."status" = 'ACTIVE'
--       AND m."contract_approved_at" IS NOT NULL
--       AND date_trunc('milliseconds', m."effective_from") <= business_at
--       AND (m."effective_to" IS NULL OR business_at < date_trunc('milliseconds', m."effective_to"))
--     LIMIT 2 FOR SHARE OF m
--   LOOP
--     IF margin_rate IS NOT NULL THEN
--       RAISE EXCEPTION 'platform_margin_ambiguous' USING ERRCODE = '23514';
--     END IF;
--     margin_rate := candidate_margin_rate;
--   END LOOP;
--   RETURN jsonb_build_object(
--     'process_id', source_process,
--     'yard_id', source_yard,
--     'service_due_amount', source_intent."amount",
--     'rule_business_at', business_at,
--     'yard_active', active_yard,
--     'tax_invoice_amount', ROUND(source_intent."amount" * COALESCE(invoice_rate, 0) / 100, 2),
--     'tax_municipal_amount', ROUND(source_intent."amount" * COALESCE(yard_municipal_rate, tenant_municipal_rate, 0) / 100, 2),
--     'platform_margin_amount', ROUND(source_intent."amount" * COALESCE(margin_rate, 0) / 100, 2)
--   );
-- END;
-- $$;
-- COMMIT;