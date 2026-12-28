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
