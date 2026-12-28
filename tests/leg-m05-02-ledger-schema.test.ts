import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { calculatePayoutPlan } from "../src/modules/payouts/payout-allocation.engine.js";
import type { PayoutCalculationInput } from "../src/modules/payouts/payout-allocation.types.js";

const migration = readFileSync(new URL(
  "../prisma/migrations/20270110071800_leg_m05_02_payout_allocation/migration.sql",
  import.meta.url,
), "utf8").replaceAll("\r\n", "\n");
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
    assert.match(schema, new RegExp(`model ${model} \\{(?:(?!\\n\\})[\\s\\S])*?@@map\\("${table}"\\)`));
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

test("G1 07:18 · o saldo direto usa a aptidão congelada e exige conta correspondente", () => {
  assert.ok(migration.includes(`AND NULLIF("payment_account_ref", '') IS NOT NULL`));
  assert.ok(migration.includes('r."tenant_id" = pr."tenant_id" AND r."yard_id" = pr."yard_id"'));
  assert.ok(migration.includes('r."id" = COALESCE(s."recipient_id", pr."recipient_id")'));
  assert.ok(migration.includes('FOR SHARE OF r'));
  assert.ok(migration.includes(`WHEN account."status" <> 'ACTIVE' THEN 'ACCOUNT_INACTIVE'`));
  assert.ok(migration.includes(`WHEN account."account_confirmed_at" IS NULL THEN 'ACCOUNT_UNCONFIRMED'`));
  assert.ok(migration.includes('INTO NEW."rule_accounts"'));
  assert.ok(migration.includes('NEW."basis_reason" := COALESCE(charge_row."rule_accounts"'));
  assert.ok(balanceSql.includes('direct_account_eligible :='));
  assert.ok(balanceSql.includes('IF direct_account_eligible THEN'));
  assert.doesNotMatch(balanceSql, /ELSIF rule_count = 1/);
  assert.ok(balanceSql.includes(`a."basis_reason" <> 'ELIGIBLE'`));
  assert.ok(balanceSql.includes(`a."payment_account_ref" IS DISTINCT FROM
          (charge_row."rule_accounts" -> a."recipient_id"::text ->> 'paymentAccountRef')`));
  assert.ok(balanceSql.includes(`h."basis_reason" = 'ELIGIBLE'`));
  assert.ok(balanceSql.includes('payout_hold_account_eligible'));
});

test("G1 07:18 · o motor distingue retenção, repasse e residual em centavos", () => {
  const active = { status: "ACTIVE", accountConfirmed: true, paymentAccountRef: "conta-sintetica" } as const;
  const base: PayoutCalculationInput = {
    serviceDueCents: 10000n, gatewayFeeCents: 0n, invoiceRate: "5", municipalRate: "2",
    platformMarginRate: "0", yardActive: true, dueRecipientId: "yard", profileShares: [], rule: null,
  };
  const rule = { kind: "DIRECT", id: "rule", version: 1, recipientId: "yard", recipient: active, percentage: "80" } as const;
  const scenarios = [
    ["apta", { rule: { ...rule, percentage: "100" } }, [9300n], [], 700n],
    ["inapta", { rule: { ...rule, recipient: { ...active, status: "INACTIVE" } } }, [], [9300n], 700n],
    ["sem conta", { rule: { ...rule, recipient: { status: "PENDING_ACCOUNT", accountConfirmed: false } } }, [], [9300n], 700n],
    ["sem regra", {}, [], [9300n], 700n],
    ["regra parcial", { rule }, [7440n], [], 2560n],
    ["tributo zero", { rule: { ...rule, percentage: "0" }, invoiceRate: "0", municipalRate: "0" }, [0n], [], 10000n],
    ["serviço líquido após ADJUSTMENT", { rule, serviceDueCents: 9000n }, [6696n], [], 2304n],
  ] as const satisfies readonly (readonly [string, Partial<PayoutCalculationInput>, readonly bigint[], readonly bigint[], bigint])[];
  for (const [name, overrides, rules, holds, residual] of scenarios) {
    const plan = calculatePayoutPlan({ ...base, ...overrides });
    assert.deepEqual(plan.allocations.filter(({ kind }) => kind === "RULE").map(({ amountCents }) => amountCents), rules, name);
    assert.deepEqual(plan.holds.map(({ amountCents }) => amountCents), holds, name);
    assert.equal(plan.allocations.find(({ kind }) => kind === "RESIDUAL")?.amountCents, residual, name);
  }
});
