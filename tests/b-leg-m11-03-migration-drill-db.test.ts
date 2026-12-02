import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  LEGACY_ACCESS_ROLE_KEYS,
  LEGACY_FIXED_ACCESS_PROFILES,
} from "../src/modules/core-saas/permissions/legacy-access.catalog.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PREFIX = "20261201190000_add_user_permission_grants";
const migration = fs.readFileSync(path.join(ROOT, "prisma", "migrations", PREFIX, "migration.sql"), "utf8");
const M03_PREFIX = "20261201200000_add_m03_access_contract";
const m03Migration = fs.readFileSync(
  path.join(ROOT, "prisma", "migrations", M03_PREFIX, "migration.sql"),
  "utf8",
);

const sqlStringList = (source: string): string[] =>
  [...source.matchAll(/'([^']+)'/g)].map((match) => match[1]);

const migratedLegacyRolePermissions = (): Map<string, Set<string>> => {
  const legacyRoles = new Set<string>(LEGACY_ACCESS_ROLE_KEYS);
  const permissionsByRole = new Map<string, Set<string>>(
    [...legacyRoles].map((role) => [role, new Set<string>()]),
  );

  for (const statement of migration.split(";")) {
    if (statement.includes("WITH profile_permissions(role_key, permission_keys)")) {
      const rows = statement.match(
        /WITH profile_permissions\(role_key, permission_keys\) AS \([\s\S]*?VALUES([\s\S]*?)\), expanded AS/,
      )?.[1];
      assert.ok(rows, "a migração deve declarar a matriz profile_permissions");
      for (const row of rows.matchAll(/\('([^']+)',\s*'([^']*)'\)/g)) {
        if (legacyRoles.has(row[1])) {
          permissionsByRole.set(row[1], new Set(row[2].split(/\s+/).filter(Boolean)));
        }
      }
      continue;
    }

    if (statement.includes("FROM roles source") && statement.includes("CROSS JOIN roles target")) {
      const source = statement.match(/source\.key = '([^']+)'/)?.[1];
      const targets = statement.match(/target\.key IN \(([^)]+)\)/)?.[1];
      assert.ok(source && targets, "a herança SQL deve nomear origem e destinos");
      for (const target of sqlStringList(targets)) {
        if (legacyRoles.has(target)) {
          permissionsByRole.set(target, new Set(permissionsByRole.get(source) ?? []));
        }
      }
      continue;
    }

    const arrayGrant = statement.match(/p\.key = ANY\(ARRAY\[([\s\S]*?)\]\)/)?.[1];
    const arrayTargets = statement.match(/r\.key IN \(([^)]+)\)/)?.[1];
    if (arrayGrant && arrayTargets) {
      for (const role of sqlStringList(arrayTargets)) {
        if (!legacyRoles.has(role)) continue;
        const rolePermissions = permissionsByRole.get(role) ?? new Set<string>();
        sqlStringList(arrayGrant).forEach((permission) => rolePermissions.add(permission));
        permissionsByRole.set(role, rolePermissions);
      }
      continue;
    }

    const singlePermission = statement.match(/p\.key = '([^']+)'/)?.[1];
    const singleRole = statement.match(/r\.key = '([^']+)'/)?.[1];
    if (singlePermission && singleRole && legacyRoles.has(singleRole)) {
      const rolePermissions = permissionsByRole.get(singleRole) ?? new Set<string>();
      if (/\bDELETE FROM role_permissions/.test(statement)) {
        rolePermissions.delete(singlePermission);
      } else {
        rolePermissions.add(singlePermission);
      }
      permissionsByRole.set(singleRole, rolePermissions);
    }
  }

  const m03Rows = m03Migration.match(
    /WITH grants\(role_key, permission_keys\) AS \([\s\S]*?VALUES([\s\S]*?)\), expanded AS/,
  )?.[1];
  assert.ok(m03Rows, "a migração M03 deve declarar a matriz grants");
  for (const row of m03Rows.matchAll(/\('([^']+)',\s*'([^']*)'\)/g)) {
    if (!legacyRoles.has(row[1])) continue;
    const rolePermissions = permissionsByRole.get(row[1]) ?? new Set<string>();
    row[2]
      .split(/\s+/)
      .filter(Boolean)
      .forEach((permission) => rolePermissions.add(permission));
    permissionsByRole.set(row[1], rolePermissions);
  }

  const revokedRole = m03Migration.match(/r\.key = '([^']+)'/)?.[1];
  const revokedPermission = m03Migration.match(/p\.key = '([^']+)'/)?.[1];
  assert.ok(revokedRole && revokedPermission, "a migração M03 deve nomear a revogação da autoridade");
  permissionsByRole.get(revokedRole)?.delete(revokedPermission);

  return permissionsByRole;
};

test("B-LEG-M11-03 migration drill: transação, tenant-first, RLS e catálogo idempotente", () => {
  assert.match(migration, /^BEGIN;/m);
  assert.match(migration, /^COMMIT;/m);
  assert.match(migration, /FOREIGN KEY \("tenant_id", "user_id"\)/);
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /current_setting\('app\.current_tenant_id'/);
  assert.match(migration, /ON CONFLICT \(key\) DO NOTHING/);
  assert.match(migration, /legacy_unit_authority_manager[\s\S]+DELETE FROM role_permissions/);
  assert.match(migration, /p\.key = 'charging:online_payment'/);
});

test("B-LEG-M11-03 migration drill: revogação é lógica e validade é consistente", () => {
  assert.match(migration, /"revoked_at" TIMESTAMPTZ/);
  assert.match(migration, /"effect" IN \('allow', 'deny'\)/);
  assert.match(migration, /"expires_at" IS NULL OR "expires_at" > "starts_at"/);
  assert.match(migration, /"effect" = 'deny' OR "expires_at" IS NOT NULL/);
  assert.doesNotMatch(migration, /DELETE FROM "user_permission_grants"/);
});

test("B-LEG-M11-03/M03-01 migration drill: catálogo runtime e migrações sequenciais coincidem", () => {
  const migrated = migratedLegacyRolePermissions();

  for (const profile of LEGACY_FIXED_ACCESS_PROFILES) {
    assert.deepEqual(
      [...profile.permissions].sort(),
      [...(migrated.get(profile.key) ?? [])].sort(),
      `perfil divergente: ${profile.key}`,
    );
  }
});
