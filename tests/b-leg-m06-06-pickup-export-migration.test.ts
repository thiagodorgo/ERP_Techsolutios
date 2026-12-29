import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

test("T-0606-MIGRAÇÃO · provisiona em uma transação somente para os três administradores de sistema", () => {
  const migrations = join("prisma", "migrations");
  const candidates = readdirSync(migrations).filter((name) => /^\d{14}_grant_auction_pickup_report_export$/.test(name));
  assert.equal(candidates.length, 1, "A migração aditiva de exportação deve existir uma única vez");
  const sql = readFileSync(join(migrations, candidates[0], "migration.sql"), "utf8")
    .replace(/^\s*--[^\n]*/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  assert.match(sql, /^BEGIN; INSERT INTO permissions \(key, description\) VALUES \('auction:pickup_report_export', '[^']+'\) ON CONFLICT \(key\) DO NOTHING; /);
  assert.match(sql, /INSERT INTO role_permissions \(role_id, permission_id\) SELECT r\.id, p\.id FROM roles r CROSS JOIN permissions p WHERE r\.tenant_id IS NULL AND r\.key IN \('super_admin', 'platform_admin', 'tenant_admin'\) AND p\.key = 'auction:pickup_report_export' ON CONFLICT \(role_id, permission_id\) DO NOTHING; COMMIT;$/);
  assert.equal(sql.split(";").length, 5, "Somente BEGIN, dois INSERTs e COMMIT");
});
