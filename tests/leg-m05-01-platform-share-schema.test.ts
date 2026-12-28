import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migrations = new URL("../prisma/migrations/", import.meta.url);
const migration = "20270110072200_add_platform_payout_share";
const rates = "platform_payout_share_rates";
const receipts = "platform_payout_share_action_receipts";
const idempotency = `CONSTRAINT "${receipts}_idempotency_key" UNIQUE ("tenant_id", "actor_user_id", "action_kind", "client_action_id")`;

test("T-PLAT-DDL-SMOKE: modelos e objetos nominais da fatia comercial", () => {
  const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
  const model = (name: string) => {
    const match = schema.match(new RegExp(`^model ${name} \\{\\r?\\n([\\s\\S]*?)^\\}`, "m"));
    assert.ok(match, `modelo Prisma ausente: ${name}`);
    return match[1]!;
  };
  const rate = model("PlatformPayoutShareRate");
  const receipt = model("PlatformPayoutShareActionReceipt");
  assert.match(model("PayoutPlatformMarginRule"), /@@map\("payout_platform_margin_rules"\)/);
  assert.match(rate, /@@map\("platform_payout_share_rates"\)/);
  assert.match(rate, /rate_percent\s+Decimal\s+@db\.Decimal\(9, 6\)/);
  assert.match(rate, /fields: \[tenant_id, supersedes_rate_id\], references: \[tenant_id, id\], onDelete: Restrict/);
  assert.doesNotMatch(rate, /\bclient_action_id\b/);
  assert.match(receipt, /@@map\("platform_payout_share_action_receipts"\)/);
  assert.match(receipt, /^\s*result_public_snapshot[ \t]+Json\s*$/m);
  assert.match(receipt, /fields: \[tenant_id, result_rate_id\], references: \[tenant_id, id\], onDelete: Restrict/);
  assert.match(receipt, /@@unique\(\[tenant_id, actor_user_id, action_kind, client_action_id\], map: "platform_payout_share_action_receipts_idempotency_key"\)/);

  const sql = readFileSync(new URL(`${migration}/migration.sql`, migrations), "utf8").trim();
  const flat = sql.replace(/\s+/g, " ");
  assert.ok(flat.startsWith("BEGIN; "));
  assert.ok(flat.endsWith(" COMMIT;"));
  for (const table of [rates, receipts]) {
    for (const definition of [
      `CREATE TABLE "${table}" (`,
      `ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY;`,
      `ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY;`,
      `CREATE POLICY "${table}_tenant_isolation" ON "${table}" USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);`,
      `CREATE TRIGGER "${table}_history_trigger" BEFORE UPDATE OR DELETE ON "${table}" FOR EACH ROW EXECUTE FUNCTION "${table}_guard_history"();`,
    ]) {
      assert.ok(flat.includes(definition), definition);
    }
  }
  for (const definition of [
    idempotency,
    '"result_public_snapshot" JSONB NOT NULL',
    `CONSTRAINT "${receipts}_tenant_rate_fkey" FOREIGN KEY ("tenant_id", "result_rate_id") REFERENCES "${rates}"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `CREATE UNIQUE INDEX "${rates}_one_active" ON "${rates}" ("tenant_id") WHERE status = 'ACTIVE';`,
    `CREATE INDEX "${rates}_tenant_status_effective_idx" ON "${rates}" ("tenant_id", "status", "effective_from");`,
  ]) {
    assert.ok(flat.includes(definition), definition);
  }
  assert.doesNotMatch(sql, /\bpayout_platform_margin_rules\b|^\s*(INSERT INTO|DROP TABLE|TRUNCATE)\b/m);
});
