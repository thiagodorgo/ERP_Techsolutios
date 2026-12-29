import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { calculatePayoutPlan } from "../src/modules/payouts/payout-allocation.engine.js";
import { resolveEffectivePayoutRule } from "../src/modules/payouts/payout-allocation.service.js";
import type { PayoutRule } from "../src/modules/payouts/payout.types.js";
import type { PayoutCalculationInput } from "../src/modules/payouts/payout-allocation.types.js";

const migration = readFileSync(new URL(
  "../prisma/migrations/20270110134600_leg_m05_02_payout_allocation/migration.sql",
  import.meta.url,
), "utf8").replaceAll("\r\n", "\n");
const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");

test("recipient_kind é calculado pelo PostgreSQL e o Prisma declara a mesma expressão gerada", () => {
  assert.match(migration, /"recipient_kind" TEXT GENERATED ALWAYS AS \([\s\S]*?\) STORED/);
  const allocation = schema.match(/^model PayoutAllocation \{([\s\S]*?)^\}/m)?.[1];
  assert.ok(allocation);
  assert.equal(allocation.split("\n").find(line => line.trimStart().startsWith("recipient_kind "))?.trim().replace(/^recipient_kind +String +/, "recipient_kind String "),
    String.raw`recipient_kind String @default(dbgenerated("\nCASE kind\n    WHEN 'RULE'::text THEN 'YARD'::text\n    WHEN 'RESIDUAL'::text THEN 'ORGANIZATION'::text\n    ELSE 'PLATFORM'::text\nEND"))`);
});

test("T-08 · a guarda de criação e avanço cobre a cabeça e as partes", () => {
  const history = migration.match(/CREATE FUNCTION "payout_preserve_ledger_history"\(\)[\s\S]*?\$\$;/)?.[0];
  assert.ok(history);
  for (const table of ["payout_charges", "payout_allocations"]) {
    assert.ok(migration.includes(`CREATE TRIGGER "${table}_preserve_history"\n` +
      `  BEFORE INSERT OR UPDATE OR DELETE ON "${table}"\n` +
      '  FOR EACH ROW EXECUTE FUNCTION "payout_preserve_ledger_history"();'), table);
  }
  assert.ok(history.includes(`NEW."status" IS DISTINCT FROM 'CALCULATED'`));
  assert.ok(history.includes(`OLD."status" = 'CALCULATED' AND NEW."status" = 'SENT'`));
  const partCapture = migration.match(/CREATE FUNCTION "payout_capture_part_basis"\(\)[\s\S]*?\$\$;/)?.[0];
  assert.ok(partCapture);
  assert.ok(partCapture.includes(`i."status" = 'pending' AND i."paid_amount" = 0`));
  assert.ok(partCapture.includes('FOR SHARE OF i'));
});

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
  assert.doesNotMatch(migration, /CREATE TABLE "payout_platform_margin_rules"/);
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

const ruleSelectionSql = migration.match(/CREATE FUNCTION "payout_check_rule"\([\s\S]*?\$\$;/)?.[0] ?? "";
const balanceSql = migration.match(/CREATE FUNCTION "payout_charge_assert_balance"\(\)[\s\S]*?\$\$;/)?.[0] ?? "";

test("sem regra a reserva não tem recebedor e com regra o recebedor é obrigatório", () => {
  for (const name of ["fallback_recipient", "rule_price_sheet_item"]) {
    assert.ok(!migration.includes(`${name}_id`), name);
  }
  assert.match(schema, /due_recipient_id\s+String\?/);
  assert.ok(migration.includes('CREATE UNIQUE INDEX "payout_holds_tenant_charge_undesignated_key"\n' +
    '  ON "payout_holds" ("tenant_id", "charge_id") WHERE "due_recipient_id" IS NULL;'));
  assert.ok(balanceSql.includes('charge_row."rule_id" IS NULL AND h."due_recipient_id" IS NOT NULL'));
  assert.ok(balanceSql.includes('charge_row."rule_id" IS NOT NULL AND h."due_recipient_id" IS NULL'));
});

test("G1 · regra direta, o mesmo recebedor é obrigatório com RULE ou com reserva", () => {
  assert.ok(ruleSelectionSql.includes('part."rule_id" IS DISTINCT FROM charge_row."rule_id"'));
  assert.ok(ruleSelectionSql.includes('account := charge_row."rule_accounts" -> part."recipient_id"::text'));
  assert.ok(ruleSelectionSql.includes('OR account IS NULL'));
  assert.ok(balanceSql.includes('h."due_recipient_id" IS DISTINCT FROM direct_recipient_id'));
});

test("G1 · perfil, RULE e reservas devem apontar para os sócios do perfil congelado", () => {
  assert.ok(ruleSelectionSql.includes('charge_row."profile_id" IS DISTINCT FROM winner."profile_id"'));
  assert.ok(ruleSelectionSql.includes('part."profile_id" IS DISTINCT FROM charge_row."profile_id"'));
  assert.ok(balanceSql.includes('FULL JOIN posted USING ("recipient_id")'));
  assert.ok(balanceSql.includes('AND NOT (charge_row."rule_accounts" ? h."due_recipient_id"::text)'));
});

test("G1 · base zero admite cabeça sem reserva e preserva a exigência de valor positivo", () => {
  assert.ok(balanceSql.includes("yard_total <> expected_yard_total"));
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
  assert.ok(ruleSelectionSql.includes(`part."basis_reason" <> 'ELIGIBLE'`));
  assert.ok(ruleSelectionSql.includes(`part."payment_account_ref" IS DISTINCT FROM (account ->> 'paymentAccountRef')`));
  assert.ok(balanceSql.includes(`h."basis_reason" = 'ELIGIBLE'`));
  assert.ok(balanceSql.includes('payout_hold_account_eligible'));
});

test("G1 07:18 · o motor distingue retenção, repasse e residual em centavos", () => {
  const active = { status: "ACTIVE", accountConfirmed: true, paymentAccountRef: "conta-sintetica" } as const;
  const base: PayoutCalculationInput = {
    serviceDueCents: 10000n, gatewayFeeCents: 0n, invoiceRate: "5", municipalRate: "2",
    platformMarginRate: "0", yardActive: true, profileShares: [], rule: null,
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

for (const [name, predicate] of [
  ["organização", 'pr."tenant_id" = charge_row."tenant_id"'],
  ["pátio", 'pr."yard_id" = charge_row."yard_id"'],
  ["situação", 'pr."status" = \'ACTIVE\''],
  ["início inclusivo", `date_trunc('milliseconds', pr."effective_from") <= charge_row."rule_business_at"`],
  ["fim exclusivo", `pr."effective_to" IS NULL OR charge_row."rule_business_at" < date_trunc('milliseconds', pr."effective_to")`],
  ["seleção só YARD", 'AND pr."scope" = \'YARD\''],
  ["empate", 'LIMIT 2 FOR SHARE OF pr'],
  ["data válida", 'NOT isfinite(charge_row."rule_business_at")'],
  ["regra selecionada", 'charge_row."rule_id" IS DISTINCT FROM winner."id"'],
  ["versão", `part."rule_version" IS DISTINCT FROM (charge_row."rule_snapshot" ->> 'version')::integer`],
  ["versão do perfil", `part."profile_version" IS DISTINCT FROM (charge_row."rule_snapshot" ->> 'profileVersion')::integer`],
  ["fração", `part."rate" IS DISTINCT FROM (account ->> 'percentage')::numeric`],
] as const) {
  test(`G1 07:38 · seleção congelada exige ${name}`, () => {
    assert.ok(ruleSelectionSql.includes(predicate), predicate);
  });
}

test("G1 07:38 · seleção, parte e fechamento passam pela mesma validação", () => {
  assert.ok(migration.includes('NEW."rule_snapshot" := "payout_check_rule"(NEW, NULL::"payout_allocations")'));
  assert.ok(balanceSql.includes('PERFORM "payout_check_rule"(charge_row, part)'));
  for (const [trigger, table] of [
    ["payout_charge_balance_deferred", "payout_charges"],
    ["payout_allocation_balance_deferred", "payout_allocations"],
  ]) {
    assert.ok(migration.includes(
      `CREATE CONSTRAINT TRIGGER "${trigger}"
  AFTER INSERT OR UPDATE ON "${table}"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "payout_charge_assert_balance"()`,
    ));
  }
  assert.ok(balanceSql.includes(`ROUND(charge_row."distributable_base_amount" * (charge_row."rule_snapshot" ->> 'percentage')::numeric / 100, 2)`));
  assert.ok(balanceSql.includes('FROM jsonb_each(charge_row."rule_accounts")'));
});

test("G1 07:38 · mudança no resolvedor exige rever a matriz de paridade com SQL", () => {
  const resolver = readFileSync(new URL("../src/modules/payouts/payout-allocation.service.ts", import.meta.url), "utf8")
    .replace(/\/\/[^\r\n]*/g, "").replace(/\s+/g, "");
  assert.equal(createHash("sha256").update(resolver).digest("hex"),
    "77be04ffd0485f4b0b64b957d99e60a8a14dad596b0c59c5f3c8827f6edfee58",
    "Revise os predicados de seleção no SQL e os casos de paridade antes de atualizar esta assinatura.");
});

const businessAt = new Date("2026-06-01T00:00:00Z");
const nextMillisecond = new Date(businessAt.getTime() + 1);
const selectedRule: PayoutRule = {
  id: "r1", tenantId: "org", yardId: "yard", status: "ACTIVE", scope: "YARD",
  effectiveFrom: businessAt, effectiveTo: nextMillisecond, version: 3, recipientId: "partner", percentage: "80",
  reason: "Fixture", createdBy: "actor", updatedBy: "actor", createdAt: businessAt, updatedAt: businessAt,
};
for (const [name, overrides, shouldPay] of [
  ["início igual e fim posterior", {}, true],
  ["arquivada", { status: "ARCHIVED" }, false],
  ["sem início", { effectiveFrom: undefined }, false],
  ["início posterior", { effectiveFrom: nextMillisecond }, false],
  ["fim igual", { effectiveTo: businessAt }, false],
  ["pátio diferente", { yardId: "other" }, false],
  ["item ativo ignorado sem item verificado", { scope: "YARD_ITEM", priceSheetItemId: "item" }, false],
] as const satisfies readonly (readonly [string, Partial<PayoutRule>, boolean])[]) {
  test(`G1 07:38 · resolução e cálculo em memória com regra ${name}`, () => {
    const winner = resolveEffectivePayoutRule([{ ...selectedRule, ...overrides }], "yard", null, businessAt);
    const plan = calculatePayoutPlan({
      serviceDueCents: 10000n, gatewayFeeCents: 0n, invoiceRate: "5", municipalRate: "2", platformMarginRate: "0",
      yardActive: true, profileShares: [],
      rule: winner && { kind: "DIRECT", id: winner.id, version: winner.version,
        recipientId: winner.recipientId!, percentage: winner.percentage!,
        recipient: { status: "ACTIVE", accountConfirmed: true, paymentAccountRef: "fixture" } },
    });
    assert.deepEqual(plan.holds.map(({ amountCents, reason }) => [amountCents, reason]),
      shouldPay ? [] : [[9300n, "NO_RULE"]]);
    assert.deepEqual(plan.allocations.map(({ kind, amountCents, ruleVersion }) => [kind, amountCents, ruleVersion]),
      shouldPay ? [["RULE", 7440n, 3], ["RESIDUAL", 2560n, undefined]] : [["RESIDUAL", 700n, undefined]]);
  });
}

test("T-E2 · fatos relidos e classificação completa da cabeça", () => {
  const facts = migration.match(/CREATE FUNCTION "payout_charge_facts"\([\s\S]*?\$\$;/)?.[0];
  assert.ok(facts);
  const source = [
    "process_id", "yard_id", "service_due_amount", "rule_business_at",
    "yard_active", "tax_invoice_amount", "tax_municipal_amount", "platform_margin_amount",
  ];
  const returned = facts.match(/RETURN jsonb_build_object\(([\s\S]*?)\n  \);/)?.[1];
  assert.ok(returned);
  assert.deepEqual([...returned.matchAll(/^\s*'([^']+)',/gm)].map(([, key]) => key), source);
  const model = schema.match(/model PayoutCharge \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(model);
  const fields = [...model.matchAll(/^\s*(\w+)\s+(?:String|Decimal|DateTime|Boolean|Json|PayoutAllocationStatus)\??(?=\s|$)/gm)]
    .map(([, key]) => key);
  const classified = {
    source,
    check: ["gateway_fee_amount", "gross_amount", "distributable_base_amount"],
    foreignKey: ["tenant_id", "intent_id"],
    captured: ["rule_id", "profile_id", "rule_snapshot", "rule_accounts"],
    identity: ["id", "status", "created_at", "updated_at"],
    cancellationAudit: ["cancelled_at", "cancelled_by", "cancel_reason"],
  };
  assert.deepEqual(fields.sort(), Object.values(classified).flat().sort());
  assert.ok(migration.includes('CONSTRAINT "payout_charges_gateway_fee_zero_check" CHECK ("gateway_fee_amount" = 0)'));
  assert.ok(migration.includes('IF (supplied -> fact.key) IS DISTINCT FROM fact.value THEN'));
  assert.ok(migration.includes("DETAIL = fact.key"));
  assert.doesNotMatch(balanceSql, /payout_charge_facts/);
});

test("T-E3 · seleção só YARD recusa ambiguidade e desconsidera regra de item", () => {
  assert.doesNotMatch(ruleSelectionSql, /YARD_ITEM|price_sheet_item_id/);
  assert.match(ruleSelectionSql, /LIMIT 2 FOR SHARE OF pr[\s\S]*?ELSE\s+RAISE EXCEPTION 'payout_rule_ambiguous'/);
  const item: PayoutRule = { ...selectedRule, id: "item-rule", scope: "YARD_ITEM", priceSheetItemId: "item" };
  assert.equal(resolveEffectivePayoutRule([item, selectedRule], "yard", null, businessAt)?.id, selectedRule.id);
  assert.equal(resolveEffectivePayoutRule([item], "yard", null, businessAt), null);
});

test("T-G1-DESTINOS · captura exige conta do residual e plataforma interna", () => {
  const recipientMigration = readFileSync(new URL(
    "../prisma/migrations/20270110140300_payout_platform_internal_recipient/migration.sql",
    import.meta.url,
  ), "utf8").replaceAll("\r\n", "\n");
  const [forward, rollback] = recipientMigration.split(/^-- ROLLBACK[^\n]*\n/m);
  const capturePattern = /CREATE OR REPLACE FUNCTION "payout_capture_part_basis"\(\)[\s\S]*?\$\$;/;
  const capture = forward.match(capturePattern)?.[0] ?? "";
  assert.ok(capture.includes('NEW."payment_account_ref" IS DISTINCT FROM destination."payment_account_ref"'),
    "RESIDUAL deve conferir a referência congelada com o cadastro");
  assert.ok(capture.includes('NEW."payment_account_ref" IS NOT NULL'),
    "PLATFORM_MARGIN deve recusar referência na parcela");
  const previousCapture = migration.match(/CREATE FUNCTION "payout_capture_part_basis"\(\)[\s\S]*?\$\$;/)?.[0];
  assert.ok(previousCapture);
  assert.ok(rollback, "o bloco de reversão deve estar documentado");
  assert.equal(rollback.replace(/^-- ?/gm, "").match(capturePattern)?.[0],
    previousCapture.replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION"));
});
