import assert from "node:assert/strict";
import test from "node:test";

import * as catalog from "../src/modules/core-saas/permissions/catalog.js";
import { createTenantContextFromRequestActor } from "../src/modules/core-saas/middleware/tenant-context.middleware.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";

// -----------------------------------------------------------------------------------------------
// B-RBAC-CHAVE-CAIXA (decisão do dono D-DONO-0512-CHAVE-CAIXA-A) — chave de permissão com maiúscula
// passa a valer no modo banco.
//
// O conjunto do catálogo guardava a grafia original e a consulta vinha em minúsculas: toda chave com
// maiúscula (as chaves de tela `screen:`) era "inválida", e o resolvedor do banco, o ajuste individual e
// o cabeçalho de desenvolvimento a descartavam. O conserto troca o conjunto por um ÍNDICE (chave
// normalizada -> grafia do catálogo) e, pela Emenda 1, só compara com o catálogo a entrada toda ASCII:
// `toLowerCase` dobra o sinal Kelvin em "k" e `trim` remove espaços fora do ASCII, e a variante não pode
// passar a valer como a chave do catálogo (T12).
//
// Nenhum teste fixa contagem (chaves, papéis, pontos): tudo deriva do catálogo e do motor em que roda.
// Os acessos a `canonicalizePermission` e `buildPermissionIndex` são pelo namespace de propósito: na base
// elas não existem, e o vermelho-controle tem de ser por caso, não por falha de carga do arquivo.
// -----------------------------------------------------------------------------------------------

const { DEFAULT_ROLES, PERMISSION_CATALOG, ROLE_PERMISSIONS, isValidPermission, normalizePermission, validatePermission } =
  catalog;

type Canonicalize = (permission: string) => string | undefined;
type BuildIndex = (keys: readonly string[]) => ReadonlyMap<string, string>;

const canonicalize = (permission: string): string | undefined => {
  const fn = (catalog as unknown as { canonicalizePermission?: Canonicalize }).canonicalizePermission;

  assert.equal(typeof fn, "function", "catalog.canonicalizePermission existe");

  return fn!(permission);
};

const CAMEL = "screen:operations.workOrders";
const KELVIN = String.fromCodePoint(0x212a);
const NBSP = String.fromCodePoint(0x00a0);
const NOW = new Date("2026-12-05T12:00:00.000Z");

const catalogKeys = PERMISSION_CATALOG as readonly string[];

function service(roleKeys: readonly string[], grants: readonly ReturnType<typeof grant>[] = []) {
  return new PersistentAuthorizationService(
    { listByUserForTenant: async () => [{ role: { id: "role-1", key: "legacy_management_consultation" } }] },
    { listPermissionsByRoleId: async () => roleKeys.map((key) => ({ permission: { key } })) },
    { findStatusForTenant: async () => ({ status: "active" }) },
    { listByUserForTenant: async () => grants },
    () => NOW,
  );
}

function grant(key: string, effect: "allow" | "deny") {
  return {
    permission: { key },
    effect,
    starts_at: new Date("2026-12-01T00:00:00.000Z"),
    expires_at: new Date("2026-12-31T00:00:00.000Z"),
    revoked_at: null,
  };
}

const resolve = (svc: PersistentAuthorizationService) => svc.resolveForActor({ tenantId: "t", userId: "u" });

function devHeaderPermissions(permissions: readonly string[]): readonly string[] {
  const context = createTenantContextFromRequestActor(
    { authType: "legacy_headers", tenantId: "t", userId: "u", roles: ["tenant_admin"], permissions } as never,
    true,
  );

  return context.permissions;
}

const visible = (value: string): string =>
  [...value].map((ch) => (ch.codePointAt(0)! > 0x7f ? `<U+${ch.codePointAt(0)!.toString(16)}>` : ch)).join("");

test("T1 (A1) toda chave do catálogo é válida na própria grafia", () => {
  assert.ok(catalogKeys.some((key) => key !== key.toLowerCase()), "o catálogo tem chave com maiúscula");
  assert.deepEqual(
    catalogKeys.filter((key) => !isValidPermission(key)),
    [],
  );
});

test("T2 (A2) o catálogo não tem colisão depois de normalizar", () => {
  assert.equal(new Set(catalogKeys.map(normalizePermission)).size, catalogKeys.length);
});

test("T2b (A2) o índice recusa duas chaves que colidem depois de normalizar", () => {
  const build = (catalog as unknown as { buildPermissionIndex?: BuildIndex }).buildPermissionIndex;

  assert.equal(typeof build, "function", "catalog.buildPermissionIndex existe");
  assert.throws(() => build!(["a:b", "A:B"]), /collide/);
  assert.throws(() => build!(["a:b", "a:b"]), /collide/);
  assert.equal(build!(["a:b", "a:c"]).size, 2);
  assert.equal(build!(["a:b", "A:c"]).get("a:c"), "A:c");
});

test("T3 (A3) chave fora do catálogo continua inválida", () => {
  const normalized = new Set(catalogKeys.map(normalizePermission));
  const fixed = [
    "",
    " ",
    "screen:",
    "*",
    "screen:*",
    "screen:platform.dashboard",
    `${CAMEL}2`,
    "screen:operations.work orders",
    "work_orders:fly",
    `${CAMEL},work_orders:read`,
  ];
  const generated = catalogKeys
    .flatMap((key) => [`${key}x`, `x${key}`, key.slice(0, -1), key.replace(":", "::")])
    .filter((key) => !normalized.has(normalizePermission(key)));

  assert.ok(generated.length > catalogKeys.length, "variações geradas do catálogo");
  assert.deepEqual(
    [...fixed, ...generated].filter((key) => isValidPermission(key)),
    [],
  );
});

test("T4 (A4) canonicalizePermission e validatePermission devolvem a grafia do catálogo", () => {
  for (const key of catalogKeys) {
    for (const variant of [key, key.toUpperCase(), key.toLowerCase(), ` ${key.toUpperCase()} `, `\t${key.toLowerCase()}\r\n`]) {
      assert.equal(canonicalize(variant), key, `canonicalize(${JSON.stringify(variant)})`);
      assert.equal(validatePermission(variant), key, `validate(${JSON.stringify(variant)})`);
    }
  }

  assert.equal(canonicalize("work_orders:fly"), undefined);
  assert.throws(() => validatePermission("work_orders:fly"), /Invalid permission/);
});

test("T5a (A5) resolvedor do banco: a chave com maiúscula concedida ao papel chega a permissions", async () => {
  const result = await resolve(service([CAMEL, "impound:read", "nao:existe"]));

  assert.deepEqual([...result.permissions].sort(), ["impound:read", CAMEL].sort());
});

test("T5b (A6) chave gravada em outra grafia não vira a chave do catálogo", async () => {
  const result = await resolve(service([CAMEL.toUpperCase(), CAMEL.toLowerCase(), "IMPOUND:READ"]));

  assert.equal(result.permissions.includes(CAMEL as never), false);
  assert.equal(result.permissions.includes("impound:read" as never), false);
});

test("T6 (A7) ajuste individual em chave com maiúscula: allow soma, deny tira", async () => {
  const allowed = await resolve(service(["impound:read"], [grant(CAMEL, "allow")]));

  assert.equal(allowed.permissions.includes(CAMEL as never), true);

  const denied = await resolve(service([CAMEL, "impound:read"], [grant(CAMEL, "deny")]));

  assert.deepEqual(denied.permissions, ["impound:read"]);
});

test("T7 (A8) cabeçalho de desenvolvimento: a chave pedida entra na grafia do catálogo", () => {
  assert.deepEqual(
    [...devHeaderPermissions([CAMEL.toUpperCase(), "Work_Orders:Read", "nao:existe"])].sort(),
    [CAMEL, "work_orders:read"].sort(),
  );
});

test("T9 (A9) modo memória: o contexto de cada papel é igual ao catálogo", () => {
  for (const role of DEFAULT_ROLES) {
    const context = createTenantContextFromRequestActor(
      { authType: "jwt", tenantId: "t", userId: "u", roles: [role], permissions: [] } as never,
      false,
    );

    assert.deepEqual(context.permissions, [...new Set(ROLE_PERMISSIONS[role])], role);
  }
});

test("T11 (A10) chave minúscula com entrada ASCII: aceitar ou recusar é igual ao de antes", () => {
  const exact = new Set<string>(catalogKeys);
  const before = (permission: string): boolean => exact.has(permission.trim().toLowerCase());
  const lowercase = catalogKeys.filter((key) => key === key.toLowerCase());
  const variants = lowercase.flatMap((key) => [key, key.toUpperCase(), ` ${key} `, `${key}x`, key.slice(1)]);

  assert.ok(lowercase.length > 0);
  assert.deepEqual(
    variants.filter((variant) => isValidPermission(variant) !== before(variant)),
    [],
  );
});

// ---- Emenda 1: ponto fora do ASCII nunca chega a uma chave do catálogo ----------------------------
// As duas listas são DERIVADAS do motor em tempo de teste (0x80..0x10FFFF, sem os substitutos).
type ReachingPoints = { folding: Array<[number, string]>; spaces: number[] };

function pointsReachingAscii(): ReachingPoints {
  const folding: Array<[number, string]> = [];
  const spaces: number[] = [];

  for (let codePoint = 0x80; codePoint <= 0x10ffff; codePoint += 1) {
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
      continue;
    }

    const ch = String.fromCodePoint(codePoint);
    const lower = ch.toLowerCase();

    if (/^[\x00-\x7f]+$/.test(lower)) {
      folding.push([codePoint, lower]);
    }

    if (ch.trim() === "") {
      spaces.push(codePoint);
    }
  }

  return { folding, spaces };
}

function unicodeVariants(key: string, points: ReachingPoints): string[] {
  const variants: string[] = [];
  const lowerKey = key.toLowerCase();

  for (const [codePoint, lower] of points.folding) {
    for (let index = lowerKey.indexOf(lower); index !== -1; index = lowerKey.indexOf(lower, index + 1)) {
      variants.push(key.slice(0, index) + String.fromCodePoint(codePoint) + key.slice(index + lower.length));
    }
  }

  for (const codePoint of points.spaces) {
    const ch = String.fromCodePoint(codePoint);

    variants.push(ch + key, key + ch, ch + key + ch, ` ${ch}${key}`, `${key}${ch} `);
  }

  return variants;
}

test("T12 (A15) ponto fora do ASCII que toLowerCase ou trim levariam a uma chave do catálogo é recusado", async () => {
  const points = pointsReachingAscii();

  assert.ok(points.folding.some(([codePoint]) => codePoint === 0x212a), "o motor dobra o sinal Kelvin");
  assert.ok(points.spaces.includes(0xa0), "o motor apara o espaço U+00A0");

  const accepted: string[] = [];
  let keysWithFolding = 0;

  for (const key of catalogKeys) {
    const variants = unicodeVariants(key, points);

    if (variants.length > points.spaces.length * 5) {
      keysWithFolding += 1;
    }

    for (const variant of variants) {
      let validated = true;

      try {
        validatePermission(variant);
      } catch {
        validated = false;
      }

      if (isValidPermission(variant) || canonicalize(variant) !== undefined || validated) {
        accepted.push(variant);
      }
    }
  }

  assert.ok(keysWithFolding > 0, "há chave do catálogo com letra alcançada por dobra");
  assert.deepEqual(accepted.map(visible), []);

  // Nas portas: cabeçalho de desenvolvimento e resolvedor do banco (papel e ajuste individual).
  const camelKelvin = `screen:operations.wor${KELVIN}Orders`;
  const lowerKelvin = `wor${KELVIN}_orders:read`;

  assert.deepEqual(devHeaderPermissions([camelKelvin, lowerKelvin, NBSP + CAMEL]), []);

  const fromRole = await resolve(service([camelKelvin, lowerKelvin, `${NBSP}impound:read`, "impound:read"]));

  assert.deepEqual(fromRole.permissions, ["impound:read"]);

  const fromGrant = await resolve(service(["impound:read"], [grant(camelKelvin, "allow")]));

  assert.deepEqual(fromGrant.permissions, ["impound:read"]);
});
