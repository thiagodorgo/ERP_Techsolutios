import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PREFIX = "20261203010000_grant_report_permissions";
const migration = fs.readFileSync(
  path.join(ROOT, "prisma", "migrations", PREFIX, "migration.sql"),
  "utf8",
);

const REPORT_PERMISSIONS = ["reports:money:read", "reports:export"] as const;
const EXPECTED_ROLES = {
  "reports:money:read": ["super_admin", "platform_admin", "tenant_admin", "manager", "finance", "auditor"],
  "reports:export": ["super_admin", "platform_admin", "tenant_admin", "manager", "finance"],
} as const;

const sqlRolesFor = (permission: (typeof REPORT_PERMISSIONS)[number]): string[] => {
  const statement = migration
    .split(";")
    .find((candidate) => candidate.includes(`p.key = '${permission}'`));
  assert.ok(statement, `a migração deve conceder ${permission}`);
  const roleList = statement.match(/r\.key IN \(([^)]+)\)/)?.[1];
  assert.ok(roleList, `a concessão de ${permission} deve nomear os papéis`);
  return [...roleList.matchAll(/'([^']+)'/g)].map((match) => match[1]).sort();
};

test("B-LEG-M13-01 migration drill: a migração é atômica, aditiva e idempotente", () => {
  assert.match(migration, /^BEGIN;/m);
  assert.match(migration, /^COMMIT;/m);
  assert.match(migration, /INSERT INTO permissions/);
  assert.match(migration, /ON CONFLICT \(key\) DO NOTHING/);
  assert.equal(
    (migration.match(/ON CONFLICT \(role_id, permission_id\) DO NOTHING/g) ?? []).length,
    REPORT_PERMISSIONS.length,
  );
  assert.doesNotMatch(migration, /\b(?:DELETE|UPDATE|TRUNCATE|DROP)\b/i);
});

test("B-LEG-M13-01 migration drill: cada permissão recebe exatamente os papéis do catálogo runtime", () => {
  for (const permission of REPORT_PERMISSIONS) {
    const runtimeRoles = Object.entries(ROLE_PERMISSIONS)
      .filter(([, permissions]) => permissions.includes(permission))
      .map(([role]) => role)
      .sort();
    assert.deepEqual(sqlRolesFor(permission), [...EXPECTED_ROLES[permission]].sort());
    const additions = permission === "reports:money:read" ? ["legacy_finance"] : [];
    assert.deepEqual([...sqlRolesFor(permission), ...additions].sort(), runtimeRoles, `${permission} divergiu do catálogo`);
  }
});
