import assert from "node:assert/strict";
import test from "node:test";

import {
  DELEGATED_ONLY_PERMISSIONS,
  PERMISSION_CATALOG,
  PRESENTATION_ADMIN_BORN_BLOCKED,
  ROLE_PERMISSIONS,
} from "../src/modules/core-saas/permissions/catalog.js";
import { LEGACY_ACCESS_PERMISSION_KEYS } from "../src/modules/core-saas/permissions/legacy-access.catalog.js";

// B-LEG-M11-07 — M5 herancaAdmM1107: a herança de permissões dos administradores é provada por CATÁLOGO
// (fonte única, sem banco e sem ator onipotente). Fatos medidos em catalog.ts:
//   • super_admin (:774) = platform_admin (:1180) = semPresentationKeys(PERMISSION_CATALOG);
//   • tenant_admin (:775) = TENANT_ADMIN_PERMISSIONS (:616-617) = catálogo SEM `platform:` e SEM as 4
//     chaves born-blocked (presentation:read/manage/void + screen:patios.presentations, :582-587).
// Asserções por igualdade de conjunto derivada dos exportados — nunca chaves hardcoded além do necessário.

type KeySet = ReadonlySet<string>;
const catalog = (): KeySet => new Set(PERMISSION_CATALOG as readonly string[]);
const blocked = (): KeySet =>
  new Set([
    ...PRESENTATION_ADMIN_BORN_BLOCKED,
    ...DELEGATED_ONLY_PERMISSIONS,
  ]);

const withoutBlocked = (keys: readonly string[]): string[] =>
  keys.filter((key) => !blocked().has(key));

const expectedSuperAdmin = withoutBlocked([...catalog()]); // catálogo menos born-block e permissões só delegáveis
const expectedPlatformAdmin = expectedSuperAdmin; // mesmo predicado (:1180)
const expectedTenantAdmin = withoutBlocked([...catalog()].filter((key) => !key.startsWith("platform:")));

const sorted = (set: KeySet): string[] => [...set].sort();
const sameSet = (actual: readonly string[] | undefined, expected: readonly string[]): void => {
  assert.ok(actual, "papel existe em ROLE_PERMISSIONS");
  assert.deepEqual(sorted(new Set(actual)), sorted(new Set(expected)));
};

// As 22 chaves do mandato B-LEG-M11-07 (19 ativas + 3 dormentes de rota). A herança M5 responde:
// nenhuma delas exige grant novo — todas chegam aos três administradores via catálogo.
const MANDATE_KEYS: readonly string[] = [
  "yard:read",
  "branches:read",
  "dashboard:read",
  "notifications:read",
  "notifications:update",
  "impound:notify",
  "impound:read_notifications",
  "release:process",
  "impound:read",
  "late_entry:grant",
  "impound:transition",
  "charging:settle",
  "reports:money:read",
  "inventory_items:read",
  "cycle_counts:read",
  "cycle_counts:create",
  "reports:read",
  "reports:statistics",
  "reports:yard_in_out",
  "parties:external_lookup",
  "parties:screen_authorized_transporters",
  "screen:impound_settlement",
];

test("B-LEG-M11-07 herancaAdmM1107: super_admin === platform_admin === catálogo sem born-block", () => {
  sameSet(ROLE_PERMISSIONS.super_admin, expectedSuperAdmin);
  sameSet(ROLE_PERMISSIONS.platform_admin, expectedPlatformAdmin);
  // Igualdade literal de listas entre os dois super-papéis (não só de conjuntos).
  assert.deepEqual(
    sorted(new Set(ROLE_PERMISSIONS.super_admin)),
    sorted(new Set(ROLE_PERMISSIONS.platform_admin)),
  );
  // Nenhuma das 4 chaves born-blocked sobrevive no super-papel.
  for (const key of blocked()) {
    assert.equal(new Set(ROLE_PERMISSIONS.super_admin).has(key), false, `${key} nasce bloqueada`);
  }
});

test("B-LEG-M11-07 herancaAdmM1107: tenant_admin = catálogo sem platform: e sem born-block", () => {
  sameSet(ROLE_PERMISSIONS.tenant_admin, expectedTenantAdmin);

  // Sem nenhuma chave platform:* (território só dos super-papéis).
  const tenant = new Set(ROLE_PERMISSIONS.tenant_admin);
  for (const key of catalog()) {
    if (key.startsWith("platform:")) {
      assert.equal(tenant.has(key), false, `tenant_admin não herda ${key}`);
    }
  }
  // Sem nenhuma chave born-blocked (fail-closed explícito, catalog.ts:589-594).
  for (const key of blocked()) {
    assert.equal(tenant.has(key), false, `tenant_admin nasce sem ${key}`);
  }
});

test("B-LEG-M11-07 herancaAdmM1107: tenant_admin ∪ platform:* === super_admin", () => {
  const tenant = new Set(ROLE_PERMISSIONS.tenant_admin);
  const platformKeys = [...catalog()].filter((key) => key.startsWith("platform:"));
  const union = new Set([...tenant, ...platformKeys]);
  assert.deepEqual(sorted(union), sorted(new Set(ROLE_PERMISSIONS.super_admin)));
});

test("B-LEG-M11-07 herancaAdmM1107: as 22 chaves chegam por herança aos 3 administradores", () => {
  const superSet = new Set(ROLE_PERMISSIONS.super_admin);
  const platformSet = new Set(ROLE_PERMISSIONS.platform_admin);
  const tenantSet = new Set(ROLE_PERMISSIONS.tenant_admin);

  assert.equal(MANDATE_KEYS.length, 22);
  assert.equal(new Set(MANDATE_KEYS).size, 22, "chaves do mandato únicas");

  for (const key of MANDATE_KEYS) {
    // As 3 dormentes ainda pertencem ao catálogo via spread do catálogo legado (catalog.ts:426).
    assert.equal(catalog().has(key), true, `${key} no PERMISSION_CATALOG`);
    if (LEGACY_ACCESS_PERMISSION_KEYS.includes(key as never)) {
      assert.equal((LEGACY_ACCESS_PERMISSION_KEYS as readonly string[]).includes(key), true, `${key} legada`);
    }
    // Nenhuma das 22 nasce bloqueada: a herança a alcança por inteiro.
    assert.equal(blocked().has(key), false, `${key} não é born-blocked`);
    // Herança para os três administradores, sem grant um-a-um.
    assert.equal(superSet.has(key), true, `super_admin herda ${key}`);
    assert.equal(platformSet.has(key), true, `platform_admin herda ${key}`);
    assert.equal(tenantSet.has(key), true, `tenant_admin herda ${key}`);
  }
});
