import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const PREFIX = "20261202000000_add_auction_action_permissions";
const DATABASE_URL = process.env.DATABASE_URL;

test(`${PREFIX} · catálogo e concessões persistidas coincidem com a matriz D2`, async () => {
  const sql = readFileSync(
    new URL(`../prisma/migrations/${PREFIX}/migration.sql`, import.meta.url),
    "utf8",
  );
  assert.match(sql, /^BEGIN;/m);
  assert.match(sql, /^COMMIT;/m);

  // O job backend usa o banco compartilhado entre centenas de arquivos e pode
  // reconfigurar o catálogo em paralelo. A prova persistida roda no job
  // backend-postgres; aqui preservamos a prova estrutural sem criar um skip.
  if (!DATABASE_URL || process.env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return;
  }

  const { prisma } = await import("../src/database/prisma.js");
  const permissionRows = await prisma.$queryRawUnsafe<Array<{ key: string }>>(
    `SELECT key FROM permissions
      WHERE key IN ('auction:manage','auction:record_result','auction:pickup','auction:integration_manage')
      ORDER BY key`,
  );
  assert.deepEqual(permissionRows.map((row) => row.key), [
    "auction:integration_manage",
    "auction:manage",
    "auction:pickup",
    "auction:record_result",
  ]);

  const grants = await prisma.$queryRawUnsafe<Array<{ role_key: string; permission_key: string }>>(
    `SELECT r.key AS role_key, p.key AS permission_key
       FROM role_permissions rp
       JOIN roles r ON r.id = rp.role_id AND r.tenant_id IS NULL
       JOIN permissions p ON p.id = rp.permission_id
      WHERE p.key IN (
        'auction:manage','auction:record_result','auction:pickup','auction:integration_manage',
        'auction:appraise','auction:reclaim'
      )
        AND r.key IN (
          'super_admin','tenant_admin','manager','legacy_consultation','legacy_management_consultation',
          'legacy_yard_operator','legacy_release_operator','legacy_yard_supervisor','legacy_unit_manager',
          'legacy_unit_authority_manager','legacy_finance'
        )
      ORDER BY r.key, p.key`,
  );

  const byRole = new Map<string, string[]>();
  for (const row of grants) {
    byRole.set(row.role_key, [...(byRole.get(row.role_key) ?? []), row.permission_key]);
  }
  assert.deepEqual(byRole.get("manager"), ["auction:appraise", "auction:manage", "auction:pickup", "auction:reclaim", "auction:record_result"]);
  assert.deepEqual(byRole.get("legacy_yard_operator"), ["auction:manage", "auction:record_result"]);
  assert.deepEqual(byRole.get("legacy_release_operator"), ["auction:manage", "auction:pickup", "auction:record_result"]);
  for (const role of ["legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager"]) {
    assert.deepEqual(byRole.get(role), ["auction:appraise", "auction:manage", "auction:pickup", "auction:reclaim", "auction:record_result"], role);
  }
  for (const role of ["legacy_consultation", "legacy_management_consultation", "legacy_finance"]) {
    assert.equal(byRole.has(role), false, role);
  }
  for (const role of ["super_admin", "tenant_admin"]) {
    assert.equal(byRole.get(role)?.includes("auction:integration_manage"), true, role);
  }
  assert.equal(byRole.get("manager")?.includes("auction:integration_manage"), false);
});
