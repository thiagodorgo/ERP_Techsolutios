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
const FAQ_PREFIX = "20261201210000_add_faq_and_reference_documents";
const faqMigration = fs.readFileSync(path.join(ROOT, "prisma", "migrations", FAQ_PREFIX, "migration.sql"), "utf8");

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

  return permissionsByRole;
};

const applyAdditiveLegacyRolePermissions = (
  permissionsByRole: Map<string, Set<string>>,
  additiveMigration: string,
): void => {
  const legacyRoles = new Set<string>(LEGACY_ACCESS_ROLE_KEYS);
  for (const statement of additiveMigration.split(";")) {
    if (!statement.includes("INSERT INTO role_permissions")) continue;

    const roleList = statement.match(/r\.key IN \(([^)]+)\)/)?.[1];
    const permissionList = statement.match(/p\.key IN \(([^)]+)\)/)?.[1];
    const singlePermission = statement.match(/p\.key = '([^']+)'/)?.[1];
    assert.ok(roleList, "grant aditivo deve nomear os papéis");
    assert.ok(permissionList || singlePermission, "grant aditivo deve nomear as permissões");

    const permissions = permissionList ? sqlStringList(permissionList) : [singlePermission!];
    for (const role of sqlStringList(roleList)) {
      if (!legacyRoles.has(role)) continue;
      const rolePermissions = permissionsByRole.get(role) ?? new Set<string>();
      permissions.forEach((permission) => rolePermissions.add(permission));
      permissionsByRole.set(role, rolePermissions);
    }
  }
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

test("B-LEG-M11-03/M12-10 migration drill: catálogo runtime e migrações aditivas coincidem para todo perfil", () => {
  const migrated = migratedLegacyRolePermissions();
  applyAdditiveLegacyRolePermissions(migrated, faqMigration);

  for (const profile of LEGACY_FIXED_ACCESS_PROFILES) {
    assert.deepEqual(
      [...profile.permissions].sort(),
      [...(migrated.get(profile.key) ?? [])].sort(),
      `perfil divergente: ${profile.key}`,
    );
  }
});
