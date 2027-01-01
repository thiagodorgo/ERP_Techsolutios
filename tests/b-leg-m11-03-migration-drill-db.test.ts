import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";
import { fileURLToPath } from "node:url";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import {
  LEGACY_ACCESS_ROLE_PERMISSIONS,
  LEGACY_ACCESS_ROLE_KEYS,
} from "../src/modules/core-saas/permissions/legacy-access.catalog.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PREFIX = "20261201190000_add_user_permission_grants";
const migration = fs.readFileSync(path.join(ROOT, "prisma", "migrations", PREFIX, "migration.sql"), "utf8");
const FAQ_PREFIX = "20261201210000_add_faq_and_reference_documents";
const faqMigration = fs.readFileSync(path.join(ROOT, "prisma", "migrations", FAQ_PREFIX, "migration.sql"), "utf8");
const FINANCE_PROCESS_READ_PREFIX = "20270120470100_finance_process_read";
const financeProcessReadMigration = fs.readFileSync(path.join(ROOT, "prisma", "migrations", FINANCE_PROCESS_READ_PREFIX, "migration.sql"), "utf8");
const permissionMigrationNames = fs
  .readdirSync(path.join(ROOT, "prisma", "migrations"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && entry.name >= PREFIX)
  .sort((left, right) => left.name.localeCompare(right.name))
  .map((entry) => entry.name);
const permissionMigrations = permissionMigrationNames.map((name) =>
  fs.readFileSync(path.join(ROOT, "prisma", "migrations", name, "migration.sql"), "utf8"),
);
// B-LEG-M06-03: a citação literal é o que o G6 do migration-transaction-guard exige; o assert
// prova que a derivação dinâmica (#701) inclui de fato a migração das ações do leilão.
const AUCTION_ACTION_PREFIX = "20261202000000_add_auction_action_permissions";
assert.ok(
  permissionMigrationNames.includes(AUCTION_ACTION_PREFIX),
  `o drill dinâmico deve cobrir ${AUCTION_ACTION_PREFIX}`,
);

const sqlStringList = (source: string): string[] =>
  [...source.matchAll(/'([^']+)'/g)].map((match) => match[1]);

const migratedLegacyRolePermissions = (): Map<string, Set<string>> => {
  const legacyRoles = new Set<string>(LEGACY_ACCESS_ROLE_KEYS);
  const permissionsByRole = new Map<string, Set<string>>(
    [...legacyRoles].map((role) => [role, new Set<string>()]),
  );
  const knownScreenPermissions = new Set<string>();

  for (const statement of permissionMigrations.flatMap((source) =>
    splitStatements(source).map(({ text }) => text),
  )) {
    if (/^DO\s/.test(statement.trim())) continue;
    // D-DONO-0101: a matriz do pacote também concede os acréscimos dos perfis antigos.
    if (statement.includes("INSERT INTO d01_caixaop_grants")) {
      for (const row of statement.matchAll(/\('([^']+)',\s*'([^']+)'\)/g)) {
        if (legacyRoles.has(row[1]!)) permissionsByRole.get(row[1]!)!.add(row[2]!);
      }
      continue;
    }
    // Limpeza de papel LOCAL da organização não muda o papel global, que é o que o catálogo descreve.
    if (/\bDELETE FROM role_permissions/.test(statement) && /r\.tenant_id IS NOT NULL/.test(statement)) continue;
    const arrayTargets =
      statement.match(/r\.key IN \(([^)]+)\)/)?.[1] ??
      statement.match(/r\.key = ANY\(ARRAY\[([\s\S]*?)\]\)/)?.[1];
    if (/INSERT INTO permissions/.test(statement)) {
      sqlStringList(statement)
        .filter((permission) => permission.startsWith("screen:"))
        .forEach((permission) => knownScreenPermissions.add(permission));
    }

    // Retirada sem papel nomeado vale para todos: as telas de localização (20270118180000) só abrem por liberação nominal.
    const removedFromAll = statement.match(/p\.key IN \(([^)]+)\)/)?.[1];
    if (/\bDELETE FROM role_permissions/.test(statement) && removedFromAll && !/\br\./.test(statement)) {
      const removed = sqlStringList(removedFromAll);
      for (const rolePermissions of permissionsByRole.values()) removed.forEach((permission) => rolePermissions.delete(permission));
      continue;
    }

    if (/p\.key LIKE 'screen:%'/.test(statement) && arrayTargets) {
      for (const role of sqlStringList(arrayTargets)) {
        if (!legacyRoles.has(role)) continue;
        const rolePermissions = permissionsByRole.get(role) ?? new Set<string>();
        knownScreenPermissions.forEach((permission) => rolePermissions.add(permission));
        permissionsByRole.set(role, rolePermissions);
      }
      continue;
    }

    const deletedPermissions = statement.match(/p\.key = ANY\(ARRAY\[([\s\S]*?)\]\)/)?.[1];
    const deletedPermission = statement.match(/p\.key = '([^']+)'/)?.[1];
    if (/\bDELETE FROM role_permissions/.test(statement) && (deletedPermissions || deletedPermission) && arrayTargets) {
      for (const role of sqlStringList(arrayTargets)) {
        if (!legacyRoles.has(role)) continue;
        const rolePermissions = permissionsByRole.get(role) ?? new Set<string>();
        const permissions = deletedPermissions ? sqlStringList(deletedPermissions) : [deletedPermission!];
        permissions.forEach((permission) => rolePermissions.delete(permission));
        permissionsByRole.set(role, rolePermissions);
      }
      continue;
    }

    if (/WITH (?:profile_permissions|grants)\(role_key, permission_keys\)/.test(statement)) {
      const rows = statement.match(
        /WITH (?:profile_permissions|grants)\(role_key, permission_keys\) AS \([\s\S]*?VALUES([\s\S]*?)\), expanded AS/,
      )?.[1];
      assert.ok(rows, "a migração deve declarar a matriz de permissões por papel");
      for (const row of rows.matchAll(/\('([^']+)',\s*'([^']*)'\)/g)) {
        if (legacyRoles.has(row[1])) {
          const rolePermissions = permissionsByRole.get(row[1]) ?? new Set<string>();
          row[2].split(/\s+/).filter(Boolean).forEach((permission) => rolePermissions.add(permission));
          permissionsByRole.set(row[1], rolePermissions);
        }
      }
      continue;
    }

    // A 20261229113500 (saída de caixa) usa `grants` com uma permissão por linha e entra no perfil fixo. As demais com essa forma
    // concedem suplementos, que ficam fora desta comparação.
    if (
      statement.includes("WITH legacy_grants(role_key, permission_key)") ||
      (statement.includes("WITH grants(role_key, permission_key)") && statement.includes("'charging:cash_out'"))
    ) {
      const rows = statement.match(
        /WITH (?:legacy_grants|grants)\(role_key, permission_key\) AS \([\s\S]*?VALUES([\s\S]*?)\)\s*INSERT INTO/,
      )?.[1];
      assert.ok(rows, "a migração deve declarar a matriz de concessões por papel");
      for (const row of rows.matchAll(/\('([^']+)',\s*'([^']+)'\)/g)) {
        if (!legacyRoles.has(row[1])) continue;
        const rolePermissions = permissionsByRole.get(row[1]) ?? new Set<string>();
        rolePermissions.add(row[2]);
        permissionsByRole.set(row[1], rolePermissions);
      }
      continue;
    }

    if (statement.includes("FROM roles source") && statement.includes("CROSS JOIN roles target")) {
      const source = statement.match(/source\.key = '([^']+)'/)?.[1];
      const targets = statement.match(/target\.key IN \(([^)]+)\)/)?.[1];
      assert.ok(source && targets, "a herança SQL deve nomear origem e destinos");
      for (const target of sqlStringList(targets)) {
        if (legacyRoles.has(target)) {
          const rolePermissions = permissionsByRole.get(target) ?? new Set<string>();
          (permissionsByRole.get(source) ?? new Set<string>()).forEach((permission) => rolePermissions.add(permission));
          permissionsByRole.set(target, rolePermissions);
        }
      }
      continue;
    }

    const arrayGrant = statement.match(/p\.key = ANY\(ARRAY\[([\s\S]*?)\]\)/)?.[1];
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
    if (singlePermission && arrayTargets) {
      for (const role of sqlStringList(arrayTargets)) {
        if (!legacyRoles.has(role)) continue;
        const rolePermissions = permissionsByRole.get(role) ?? new Set<string>();
        rolePermissions.add(singlePermission);
        permissionsByRole.set(role, rolePermissions);
      }
      continue;
    }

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

    // Um papel (`r.key = '...'`) e uma lista de permissões (`p.key IN (...)`), a forma da 20261224094000.
    const permissionInList = statement.match(/p\.key IN \(([^)]+)\)/)?.[1];
    if (permissionInList && singleRole && legacyRoles.has(singleRole)) {
      const rolePermissions = permissionsByRole.get(singleRole) ?? new Set<string>();
      const permissions = sqlStringList(permissionInList);
      if (/\bDELETE FROM role_permissions/.test(statement)) {
        permissions.forEach((permission) => rolePermissions.delete(permission));
      } else {
        permissions.forEach((permission) => rolePermissions.add(permission));
      }
      permissionsByRole.set(singleRole, rolePermissions);
    }
  }

  if (
    permissionMigrations.some(
      (source) =>
        source.includes("JOIN roles r ON r.key = 'legacy_finance'") &&
        source.includes("'financial_entries:reverse'"),
    )
  ) {
    permissionsByRole.get("legacy_finance")?.add("financial_entries:reverse");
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

test("B-LEG-M11-03/M03-01 migration drill: catálogo runtime e migrações sequenciais coincidem", () => {
  const migrated = migratedLegacyRolePermissions();
  applyAdditiveLegacyRolePermissions(migrated, faqMigration);
  applyAdditiveLegacyRolePermissions(migrated, financeProcessReadMigration);

  for (const role of LEGACY_ACCESS_ROLE_KEYS) {
    assert.deepEqual(
      [...new Set([
        ...LEGACY_ACCESS_ROLE_PERMISSIONS[role].filter((key) => role !== "legacy_yard_operator" || !["screen:registry.providerVehicles", "screen:registry.guincheiros"].includes(key)),
        // O pacote da Frota acrescentou Veículos e a vistoria ao operador de pátio.
        ...(role === "legacy_yard_operator" ? ["vehicles:read", "screen:registry.vehicles", "impound:yard_checklist_create", "checklist_runs:acknowledge", "checklist_runs:update", "checklist_runs:complete"] : []),
        // Triagem e a tela Órgãos e unidades são suplemento M09 no catálogo final, não na base dos perfis fixos.
        // A vistoria de coleta pela web (D-DONO-2912-VISTORIA-COLETA-WEB-TRES-REGRAS) também entra como suplemento.
        ...ROLE_PERMISSIONS[role].filter((key) => ["authority_removals:read", "authority_removals:receive", "screen:registry.authorityUnits", "checklist_runs:execute_collection_exception"].includes(key)),
      ])].sort(),
      [...(migrated.get(role) ?? [])].sort(),
      `perfil divergente: ${role}`,
    );
  }
});
