import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(new URL(
  "../prisma/migrations/20270107053500_leg_m05_02_payout_allocation/migration.sql",
  import.meta.url,
), "utf8");
const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");

test("o livro declara ENABLE, FORCE e a policy integral nas cinco tabelas", () => {
  const policy = `("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)`;
  for (const [table, model] of [
    ["tenant_payout_settings", "TenantPayoutSetting"],
    ["yard_payout_tax_settings", "YardPayoutTaxSetting"],
    ["payout_charges", "PayoutCharge"],
    ["payout_allocations", "PayoutAllocation"],
    ["payout_holds", "PayoutHold"],
  ]) {
    assert.ok(migration.includes(`CREATE TABLE "${table}" (`), table);
    assert.ok(migration.includes(`ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY;`), `ENABLE ${table}`);
    assert.ok(migration.includes(`ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY;`), `FORCE ${table}`);
    assert.ok(migration.includes(
      `CREATE POLICY "${table}_tenant_isolation" ON "${table}" USING ${policy} WITH CHECK ${policy};`,
    ), `policy ${table}`);
    assert.match(schema, new RegExp(`model ${model} \\{[^}]*@@map\\("${table}"\\)`));
  }
});

test("o livro exige tipo e pátio compatíveis e não cadastra contas ou margem", () => {
  assert.ok(migration.includes(
    "CONSTRAINT payout_recipients_kind_yard_check CHECK ((kind = 'YARD' AND yard_id IS NOT NULL) OR (kind IN ('ORGANIZATION', 'PLATFORM') AND yard_id IS NULL))",
  ));
  assert.match(schema, /model PayoutRecipient \{[^}]*yard_id\s+String\?[^}]*kind\s+String\s+@default\("YARD"\)/);
  assert.doesNotMatch(migration, /payout_platform_margin_rules/);
  assert.doesNotMatch(migration, /\bINSERT\s+INTO\s+"?payout_recipients"?\b/i);
});

test("G1 · saldo adiado confere bases e parcelas individuais do perfil", () => {
  const balance = migration.match(/CREATE FUNCTION "payout_charge_assert_balance"\(\)[\s\S]*?\$\$;/)?.[0];
  assert.ok(balance);
  assert.ok(balance.includes("yard_total <> expected_yard_total"), "base do pátio");
  assert.ok(balance.includes(
    'manager_total <> charge_row."service_due_amount" - charge_row."gateway_fee_amount" - expected_yard_total',
  ), "base da gestora");
  assert.ok(balance.includes('FULL JOIN posted USING ("recipient_id")'), "destinos esperados e gravados");
  assert.ok(balance.includes("COALESCE(posted.cents, 0) <> COALESCE(expected.cents, 0)"), "valor por beneficiário");
});

const balanceSql = migration.match(/CREATE FUNCTION "payout_charge_assert_balance"\(\)[\s\S]*?\$\$;/)?.[0] ?? "";

test("G1 · sem regra, a reserva deve coincidir com o destino congelado na cabeça", () => {
  assert.ok(migration.includes('FOREIGN KEY ("tenant_id", "yard_id", "fallback_recipient_id")'));
  assert.ok(balanceSql.includes('h."due_recipient_id" IS DISTINCT FROM charge_row."fallback_recipient_id"'));
});

test("G1 · regra direta, o mesmo recebedor é obrigatório com RULE ou com reserva", () => {
  assert.ok(balanceSql.includes('a."rule_id" IS DISTINCT FROM charge_row."rule_id"'));
  assert.ok(balanceSql.includes('a."recipient_id" IS DISTINCT FROM frozen_rule."recipient_id"'));
  assert.ok(balanceSql.includes('h."due_recipient_id" IS DISTINCT FROM frozen_rule."recipient_id"'));
});

test("G1 · perfil, RULE e reservas devem apontar para os sócios do perfil congelado", () => {
  assert.ok(balanceSql.includes('frozen_rule."profile_id" IS DISTINCT FROM charge_row."profile_id"'));
  assert.ok(balanceSql.includes('charge_row."profile_id" IS NOT NULL AND s."recipient_id" IS NULL'));
  assert.ok(balanceSql.includes('FULL JOIN posted USING ("recipient_id")'));
  assert.ok(balanceSql.includes('h."due_recipient_id" = s."recipient_id"'));
});

test("G1 · base zero admite cabeça sem reserva e preserva a exigência de valor positivo", () => {
  assert.ok(balanceSql.includes('charge_row."distributable_base_amount" > 0 AND charge_row."fallback_recipient_id" IS NULL'));
  assert.ok(migration.includes('CONSTRAINT "payout_holds_amount_check" CHECK ("amount" > 0'));
});
