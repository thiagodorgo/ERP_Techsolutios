import assert from "node:assert/strict";
import test from "node:test";

import {
  LEGACY_ACCESS_ROLE_KEYS,
  LEGACY_ACCESS_ROLE_PERMISSIONS,
} from "../src/modules/core-saas/permissions/legacy-access.catalog.js";
import * as Mapping from "../src/modules/legacy-import/legacy-permission-mapping.js";

import {
  LEGACY_USER_COLUMNS,
  reconcileLegacyUser,
  type LegacyUserContext,
  type LegacyUserRow,
} from "../src/modules/legacy-import/legacy-user-reconciliation.js";

import { syntheticLegacyProfileMap } from "./helpers/legacy-permission-map-fixture.js";

const PROFILE_MAP = syntheticLegacyProfileMap([
  { legacyProfileKey: "perfil-sintetico", categories: "CONS" },
  { legacyProfileKey: "perfil-sintetico", userKind: "authority", categories: "AUT+CONS" },
]);

function row(overrides: Partial<LegacyUserRow>): LegacyUserRow {
  const empty = Object.fromEntries(LEGACY_USER_COLUMNS.map((column) => [column, null])) as LegacyUserRow;
  return {
    ...empty,
    us_id: "LEG-001",
    us_nome: "Pessoa Sintética",
    us_email: "usuario@example.invalid",
    us_status: "S",
    us_nivel: "perfil-sintetico",
    ...overrides,
  };
}

const context: Omit<LegacyUserContext, "permissionMapping"> = {
  cutoverAt: new Date("2026-12-01T15:00:00Z"),
  businessTimeZone: "America/Sao_Paulo",
  organizationMapping: { version: "mapa-v1", approvedByRole: "group_admin", bothCompaniesResolved: true },
  operationalScopeResolved: true,
};

for (const id of ["42", 42]) {
  test(`B-LEG-M11-09 T-12: us_autoridade ${JSON.stringify(id)} é id e a conta parada vai para a revisão de autoridade`, () => {
    const user = row({ us_autoridade: id });
    for (const map of [undefined, PROFILE_MAP]) {
      const permissionMapping = Mapping.resolveLegacyPermissionMapping(user, map);
      const { status, reason, nextAction, mappedRoleKeys } = reconcileLegacyUser(user, { ...context, permissionMapping });
      assert.deepEqual(mappedRoleKeys, permissionMapping.roleKeys);
      assert.deepEqual({ status, reason, nextAction }, {
        status: "authority_review",
        reason: "authority_without_recent_proof",
        nextAction: "review_authority_individually",
      });
    }
  });
}

test("B-LEG-M11-09 T-12: marcador vazio ou zero segue o fluxo da empresa", () => {
  for (const id of [0, "0", " 0 ", "", "  ", null]) {
    const user = row({ us_autoridade: id });
    const missingMapping = Mapping.resolveLegacyPermissionMapping(user, undefined);
    assert.equal(reconcileLegacyUser(user, { ...context, permissionMapping: missingMapping }).status, "permission_pending", JSON.stringify(id));
    const result = reconcileLegacyUser(user, { ...context, permissionMapping: Mapping.resolveLegacyPermissionMapping(user, PROFILE_MAP) });
    assert.equal(result.reason, "outside_activity_window", JSON.stringify(id));
  }
});

test("B-LEG-M11-09 T-12: us_id_s2p sozinho não identifica autoridade", () => {
  const user = row({ us_id_s2p: 1 });
  const result = reconcileLegacyUser(user, { ...context, permissionMapping: Mapping.resolveLegacyPermissionMapping(user, PROFILE_MAP) });
  assert.equal(result.status, "blocked_historical");
  assert.equal(result.reason, "outside_activity_window");
});

test("B-LEG-M11-09 T-12: autoridade apagada ou inativa fica bloqueada", () => {
  const deleted = row({ us_autoridade: 42, us_apagado: "S" });
  const inactive = row({ us_autoridade: 42, us_status: "N" });
  for (const map of [undefined, PROFILE_MAP]) {
    const deletedResult = reconcileLegacyUser(deleted, { ...context, permissionMapping: Mapping.resolveLegacyPermissionMapping(deleted, map) });
    assert.equal(deletedResult.status, "blocked_historical");
    assert.equal(deletedResult.reason, "legacy_deleted");
    const inactiveResult = reconcileLegacyUser(inactive, { ...context, permissionMapping: Mapping.resolveLegacyPermissionMapping(inactive, map) });
    assert.equal(inactiveResult.status, "blocked_historical");
    assert.equal(inactiveResult.reason, "legacy_inactive");
  }
});

test("B-LEG-M11-09 T-12: autoridade parada aguarda a organização antes da revisão", () => {
  const user = row({ us_autoridade: 42 });
  const result = reconcileLegacyUser(user, {
    ...context,
    organizationMapping: undefined,
    permissionMapping: Mapping.resolveLegacyPermissionMapping(user, undefined),
  });
  assert.equal(result.status, "scope_pending");
  assert.equal(result.reason, "organization_mapping_unresolved");
});

test("B-LEG-M11-09 T-12: autoridade recente continua sujeita ao mapa de permissão", () => {
  const user = row({ us_autoridade: 42 });
  const result = reconcileLegacyUser(user, {
    ...context,
    permissionMapping: Mapping.resolveLegacyPermissionMapping(user, undefined),
    activityEvidence: { occurredAt: new Date("2026-11-30T15:00:00Z"), sourceRef: "atividade-1", unambiguous: true },
  });
  assert.equal(result.status, "permission_pending");
  assert.equal(result.reason, "permission_mapping_unresolved");
});

const validEntry = {
  legacyProfileKey: "perfil-sintetico",
  userKind: "company",
  categories: "CONS",
  capabilities: [],
  undetermined: [],
} satisfies Mapping.LegacyProfileMapInput["entries"][number];

function profileMap(...entries: Mapping.LegacyProfileMapInput["entries"]): Mapping.LegacyProfileMapInput {
  return { version: " mapa-d1-v1 ", approvedByRole: "group_admin", entries };
}

test("B-LEG-M11-09 T-02: perfil sem par, mapa nulo ou não validado fica pendente sem papel", () => {
  const map = Mapping.parseLegacyProfileMap(profileMap(
    validEntry, { ...validEntry, legacyProfileKey: "portal", userKind: "authority", categories: "AUT", undetermined: ["F10", "F11"] },
  ));
  const user = row({ us_nivel: "perfil-sintetico" });
  const cases = [
    [user, undefined, "map_missing"],
    [user, { ...map }, "map_not_validated"],
    [row({ us_nivel: null }), map, "legacy_profile_missing"],
    [row({ us_nivel: "outro" }), map, "legacy_profile_unmapped"],
    [row({ us_nivel: "portal", us_autoridade: 42 }), map, "authority_portal_only"],
  ] as const;
  for (const [legacyRow, profileMap, issue] of cases) {
    const result = Mapping.resolveLegacyPermissionMapping(legacyRow, profileMap);
    const decision = reconcileLegacyUser(legacyRow, {
      ...context,
      permissionMapping: result,
      activityEvidence: { occurredAt: new Date("2026-11-30T15:00:00Z"), sourceRef: "atividade-1", unambiguous: true },
    });
    assert.equal(decision.status, "permission_pending");
    assert.equal(decision.reason, "permission_mapping_unresolved");
    assert.equal(decision.permissionMappingIssue, issue);
    assert.equal(decision.legacyProfileKey, result.legacyProfileKey);
    assert.equal(decision.permissionMappingVersion, result.version);
    assert.deepEqual(decision.withheldCapabilities, result.withheldCapabilities);
    assert.deepEqual(decision.mappedRoleKeys, []);
    assert.deepEqual(decision.mappedPermissionKeys, []);
    assert.equal(result.resolved, false);
    assert.equal(result.issue, issue);
    assert.deepEqual(result.roleKeys, []);
    assert.deepEqual(result.permissionKeys, []);
    assert.equal(Mapping.isIssuedLegacyPermissionMapping(result), true);
    assert.equal(Object.isFrozen(result), true);
    assert.equal(Object.isFrozen(result.roleKeys), true);
    assert.equal(Object.isFrozen(result.permissionKeys), true);
    assert.equal(Object.isFrozen(result.withheldCapabilities), true);
  }
  const portal = Mapping.resolveLegacyPermissionMapping(cases[4][0], map);
  assert.deepEqual(portal.withheldCapabilities, ["F10", "F11"]);
  assert.equal(portal.portalSuggested, true);
  assert.equal(Mapping.isIssuedLegacyPermissionMapping({ ...Mapping.resolveLegacyPermissionMapping(user, undefined) }), false);
  assert.equal(Mapping.isIssuedLegacyPermissionMapping(null), false);
});

test("B-LEG-M11-09 T-05: a reconciliação recusa resultado escrito à mão ou de outra linha", () => {
  const map = Mapping.parseLegacyProfileMap(profileMap(
    { ...validEntry, categories: "CONS+PAGAR", capabilities: ["F06", "F07"], undetermined: ["F10"] },
    { ...validEntry, legacyProfileKey: "outro" },
    { ...validEntry, userKind: "authority", categories: "AUT+CONS" },
  ));
  const user = row({ us_id: " LEG-001 ", us_nivel: " perfil-sintetico " });
  const issued = Mapping.resolveLegacyPermissionMapping(user, map);
  const reconcile = (permissionMapping: Mapping.LegacyPermissionMapping) => reconcileLegacyUser(user, {
    ...context,
    activityEvidence: { occurredAt: new Date("2026-11-30T15:00:00Z"), sourceRef: "atividade-1", unambiguous: true },
    permissionMapping,
  });

  for (const [mapping, issue] of [
    [{ ...issued }, "map_not_validated"],
    [Mapping.resolveLegacyPermissionMapping({ ...user, us_id: "LEG-002" }, map), "mapping_row_mismatch"],
    [Mapping.resolveLegacyPermissionMapping({ ...user, us_nivel: "outro" }, map), "mapping_row_mismatch"],
    [Mapping.resolveLegacyPermissionMapping({ ...user, us_autoridade: 42 }, map), "mapping_row_mismatch"],
  ] as const) {
    const decision = reconcile(mapping);
    assert.equal(decision.status, "permission_pending", issue);
    assert.equal(decision.reason, "permission_mapping_unresolved");
    assert.equal(decision.permissionMappingIssue, issue);
    assert.equal(decision.legacyProfileKey, "perfil-sintetico");
    assert.equal(decision.permissionMappingVersion, null);
    assert.deepEqual(decision.withheldCapabilities, []);
    assert.deepEqual(decision.mappedRoleKeys, []);
    assert.deepEqual(decision.mappedPermissionKeys, []);
  }

  const accepted = reconcile(issued);
  assert.equal(accepted.status, "awaiting_invitation");
  assert.equal(accepted.legacyProfileKey, "perfil-sintetico");
  assert.equal(accepted.permissionMappingVersion, "mapa-d1-v1");
  assert.equal(accepted.permissionMappingIssue, null);
  assert.deepEqual(accepted.withheldCapabilities, ["F10"]);
  assert.deepEqual(accepted.mappedRoleKeys, ["legacy_consultation"]);
  assert.deepEqual(accepted.mappedPermissionKeys, Mapping.LEGACY_PROFILE_CATEGORY_PERMISSIONS.PAGAR);
});

test("B-LEG-M11-09 T-04: o mesmo perfil dá papéis diferentes para autoridade e empresa", () => {
  const map = Mapping.parseLegacyProfileMap(profileMap(
    { ...validEntry, legacyProfileKey: 12, categories: "OPER+CONS+CONS+PAGAR+PAGAR", capabilities: ["P08", "F06", "F07"], undetermined: ["F10", "F11"] },
    { ...validEntry, legacyProfileKey: "12", userKind: "authority", categories: "AUT+CONS", capabilities: ["F11"] },
  ));
  const company = Mapping.resolveLegacyPermissionMapping(row({ us_id: " conta-1 ", us_nivel: " 12 " }), map);
  const authority = Mapping.resolveLegacyPermissionMapping(row({ us_id: "conta-2", us_nivel: 12, us_autoridade: "42" }), map);
  assert.equal(company.resolved, true);
  assert.equal(company.sourceKey, "conta-1");
  assert.equal(company.legacyProfileKey, "12");
  assert.equal(company.version, "mapa-d1-v1");
  assert.equal(company.userKind, "company");
  assert.deepEqual(company.roleKeys, ["legacy_consultation", "legacy_yard_operator"]);
  assert.deepEqual(company.permissionKeys, Mapping.LEGACY_PROFILE_CATEGORY_PERMISSIONS.PAGAR);
  assert.deepEqual(company.withheldCapabilities, ["F10", "F11"]);
  assert.equal(company.portalSuggested, false);
  assert.equal(authority.sourceKey, "conta-2");
  assert.equal(authority.userKind, "authority");
  assert.deepEqual(authority.roleKeys, ["legacy_consultation"]);
  assert.deepEqual(authority.permissionKeys, []);
  assert.deepEqual(authority.withheldCapabilities, ["F11"]);
  assert.equal(authority.portalSuggested, true);
  assert.equal(Mapping.isIssuedLegacyPermissionMapping(company), true);
  assert.equal(Mapping.isIssuedLegacyPermissionMapping({ ...company }), false);
  assert.throws(() => (company.roleKeys as string[]).push("tenant_admin"));
});

const invalidMaps = [
  ["versão em branco", { ...profileMap(validEntry), version: " " }, "unapproved"],
  ["aprovador fora do grupo", { ...profileMap(validEntry), approvedByRole: "tenant_admin" }, "unapproved"],
  ["tipo antes da chave", profileMap({ ...validEntry, userKind: "other", legacyProfileKey: null }), "user_kind_invalid"],
  ...[null, -1, 0.5, Infinity, NaN, "  "].map((legacyProfileKey) =>
    [`chave ${String(legacyProfileKey)}`, profileMap({ ...validEntry, legacyProfileKey }), "profile_key_invalid"] as const),
  ["par normalizado repetido", profileMap(
    { ...validEntry, legacyProfileKey: 12 },
    { ...validEntry, legacyProfileKey: " 12 ", categories: "ADM" },
  ), "duplicate_entry"],
  ...["OUTRO", "constructor", "CONS+", [], ["CONS", 1], null].map((categories) =>
    [`categoria ${JSON.stringify(categories)}`, profileMap({ ...validEntry, categories }), "code_unknown"] as const),
  ["ADM antes das letras", profileMap({ ...validEntry, categories: "CONS+ADM", capabilities: ["f10"] }),
    "admin_not_inferred"],
  ...[
    { capabilities: ["f10"] },
    { capabilities: ["K01V"] },
    { capabilities: "P08" },
    { undetermined: ["P8"] },
    { capabilities: ["F10"], undetermined: ["F10"] },
  ].map((overrides) => [JSON.stringify(overrides), profileMap({ ...validEntry, ...overrides }),
    "capability_invalid"] as const),
  ["GESTA em empresa", profileMap({ ...validEntry, categories: "GESTA", capabilities: [
    "F10", "K02v", "K02m", "P05", "P08", "P13", "P14", "T02", "U02", "U04", "U05",
  ] }), "authority_variant_for_company"],
  ["complemento sem principal", profileMap({ ...validEntry, categories: "NOT" }), "complement_without_principal"],
  ["PAGAR sem principal", profileMap({ ...validEntry, categories: "PAGAR", capabilities: ["F06", "F07"] }),
    "complement_without_principal"],
] as const;

test("B-LEG-M11-09 T-01: mapa inválido lança e não emite resultado", async (t) => {
  for (const [label, input, reason] of invalidMaps) {
    await t.test(label, () => {
      assert.throws(
        () => Mapping.parseLegacyProfileMap({
          ...input,
          entries: [{ ...validEntry, legacyProfileKey: "primeiro-perfil" }, ...input.entries],
        }),
        { name: "Error", message: `legacy_profile_map_${reason}` },
      );
    });
  }
});

test("B-LEG-M11-09 T-01: aceita duas principais e congela uma cópia do mapa inteiro", () => {
  const categories = ["CONS", "OPER"];
  const capabilities = ["P08"];
  const undetermined = ["F10", "F11"];
  const map = Mapping.parseLegacyProfileMap(profileMap(
    { ...validEntry, legacyProfileKey: 0, categories, capabilities, undetermined },
    { ...validEntry, legacyProfileKey: " 0 ", userKind: "authority", categories: " AUT " },
  ));
  const company = map.entries.get("company:0");
  const authority = map.entries.get("authority:0");
  assert.ok(company);
  assert.ok(authority);
  assert.equal(map.version, "mapa-d1-v1");
  assert.equal(map.approvedByRole, "group_admin");
  assert.equal(map.entries.size, 2);
  assert.equal(Object.isFrozen(map), true);
  assert.equal(Object.isFrozen(map.entries), true);
  assert.equal(Object.isFrozen(company), true);
  assert.equal(Object.isFrozen(company.categories), true);
  assert.equal(Object.isFrozen(company.capabilities), true);
  assert.equal(Object.isFrozen(company.undetermined), true);
  categories.push("ADM");
  capabilities.length = 0;
  undetermined.length = 0;
  assert.deepEqual(company.categories, ["CONS", "OPER"]);
  assert.deepEqual(company.capabilities, ["P08"]);
  assert.deepEqual(company.undetermined, ["F10", "F11"]);
  assert.deepEqual(authority.categories, ["AUT"]);
});

test("B-LEG-M11-09 T-03: tabela de códigos cobre os 18 papéis legados e nenhum privilegiado", () => {
  const roles = Object.values(Mapping.LEGACY_PROFILE_CATEGORY_ROLES).filter((role) => role !== null);
  assert.equal(roles.length, 18);
  assert.deepEqual([...roles].sort(), [...LEGACY_ACCESS_ROLE_KEYS].sort());
  assert.equal(Object.hasOwn(Mapping.LEGACY_PROFILE_CATEGORY_ROLES, "ADM"), false);
  assert.equal(Mapping.LEGACY_PROFILE_CATEGORY_ROLES.AUT, null);
  assert.equal(Mapping.LEGACY_PROFILE_CATEGORY_ROLES.PAGAR, null);
  assert.deepEqual(Mapping.LEGACY_PROFILE_CATEGORY_PERMISSIONS.PAGAR, [
    "financial_payables:read", "financial_payables:create", "financial_payables:update",
    "suppliers:read", "suppliers:create", "suppliers:update",
  ]);
});

const financeLetters = [
  "F01", "F02", "F03", "F04", "F05", "F06", "F07", "F08", "K02v", "K02m", "K03v", "K03m", "K04m",
];
const supervisorLetters = ["P05", "P08", "P09", "P14"];
const authorityManagerLetters = [
  "F10", "K02v", "K02m", "P05", "P08", "P13", "P14", "T02", "U02", "U04", "U05",
];

test("B-LEG-M11-09 T-10: permissão guardada sem letra certa recusa o mapa", async (t) => {
  const cases = [
    ["CONS+FISCV", ["F04"], ["F10"], "fiscal_documents:read"],
    ["CONS+FISCV", ["F04", "F11"], [], "fiscal_documents:read"],
    ["CONS+TIT", ["F06", "F07"], [], "financial_titles:read"],
    ["CONS+TIT", ["F01", "F06", "F07"], [], "financial_titles:create"],
    ["FIN", financeLetters.filter((letter) => letter !== "F08"), ["F08"], "financial_entries:create"],
    ["CONS+PAGAR", ["F06"], ["F07"], "financial_payables:create"],
    ["GESTA", authorityManagerLetters.filter((letter) => letter !== "P08"), [], "charging:read"],
  ] as const;

  for (const [categories, capabilities, undetermined, permission] of cases) {
    await t.test(`${categories} · ${permission} · ${capabilities.join("+")}`, () => {
      const input = profileMap({
        ...validEntry, userKind: "authority", categories, capabilities, undetermined,
      });
      assert.throws(() => Mapping.parseLegacyProfileMap(input),
        { name: "Error", message: `legacy_profile_map_permission_unbacked:${permission}` });
    });
  }
});

test("B-LEG-M11-09 T-10: cada categoria aceita as próprias letras certas", () => {
  const categoriesWithEvidence = {
    CONS: [],
    CGER: [],
    OPER: ["P08"],
    LIB: ["P08", "P09"],
    SUP: supervisorLetters,
    GEST: [...authorityManagerLetters, "P09", "P15"],
    GESTA: authorityManagerLetters,
    FIN: financeLetters,
    "CONS+ANUL": ["P15"],
    "CONS+EST": ["P14"],
    "CONS+NFE": ["P13"],
    "CONS+FISC": ["F10", "F11"],
    "CONS+FISCV": ["F10"],
    "CONS+TIT": ["F01", "F02", "F06", "F07"],
    "CONS+USR": ["U02", "U04"],
    "CONS+NOT": [],
    "CONS+VEIC": [],
    "CONS+REL": [],
    "CONS+PAGAR": ["F09", "F07"],
    AUT: [],
    "FIN+TIT": ["F02", "F03", "F04", "F05", "F07", "F08", "F09", "K02v", "K02m", "K04m", "K05v", "K05m"],
  };

  const entries = Object.entries(categoriesWithEvidence).map(([categories, capabilities]) => ({
    ...validEntry,
    legacyProfileKey: categories,
    userKind: categories === "GESTA" || categories === "AUT" ? "authority" : "company",
    categories,
    capabilities,
  }));
  const map = Mapping.parseLegacyProfileMap(profileMap(...entries));
  assert.equal(map.entries.size, entries.length);
  for (const entry of entries) {
    assert.deepEqual(map.entries.get(`${entry.userKind}:${entry.legacyProfileKey}`)?.categories, entry.categories.split("+"));
  }
});

test("B-LEG-M11-09 T-10: catálogo usa letras de origem ou a lista fechada do sistema novo", () => {
  const withoutLegacyOrigin = {
    "charging:entry_items": ["OPER", "LIB", "SUP", "GEST", "GESTA"],
    "charging:cash_out": ["LIB", "SUP", "GEST"],
    "charging:cash_out_approve": ["SUP", "GEST"],
    "cheques:read": ["FIN"],
  };
  const guarded = new Set<string>(Mapping.LEGACY_PROFILE_CATEGORY_PERMISSIONS.PAGAR.filter(Mapping.isGuardedLegacyPermission));

  for (const [code, role] of Object.entries(Mapping.LEGACY_PROFILE_CATEGORY_ROLES)) {
    if (!role) continue;
    const permissions = LEGACY_ACCESS_ROLE_PERMISSIONS[role];
    for (const permission of permissions.filter(Mapping.isGuardedLegacyPermission)) guarded.add(permission);
    for (const [permission, codes] of Object.entries(withoutLegacyOrigin)) {
      assert.equal(permissions.includes(permission), codes.includes(code), `${code}: ${permission}`);
    }
    assert.equal(permissions.includes("fiscal_documents:cancel"), false, code);
  }

  assert.deepEqual(Mapping.LEGACY_PERMISSIONS_WITHOUT_LEGACY_ORIGIN, withoutLegacyOrigin);
  for (const permission of guarded) {
    assert.notEqual(
      Object.hasOwn(Mapping.LEGACY_PERMISSION_BACKING, permission),
      Object.hasOwn(withoutLegacyOrigin, permission),
      permission,
    );
  }
});

test("B-LEG-M11-09 T-04: resolve as 23 combinações do estudo", () => {
  const combinations = [
    "CONS+FISCV+USR+NOT+VEIC", "GEST+FIN+FISCV", "SUP+NFE+FISCV", "CONS", "LIB+NFE",
    "SUP+ANUL+NFE+FISCV", "CONS+FISCV+NOT", "CONS+NOT+VEIC", "OPER+NOT+VEIC+REL",
    "LIB+EST+TIT+REL", "OPER+FISCV+NOT+VEIC", "LIB+EST+NFE+FISCV+NOT", "SUP+NFE+FISCV+USR",
    "GEST", "GEST+FIN", "CONS+FISCV+NOT+REL", "LIB", "CONS+FISCV+NOT+VEIC", "OPER",
    "GEST+FIN+FISC", "CGER", "SUP+ANUL+NFE+FISCV+USR", "OPER+EST",
  ];
  const capabilities = [...new Set([...financeLetters, ...authorityManagerLetters, ...supervisorLetters, "P15"])];
  const map = Mapping.parseLegacyProfileMap(profileMap(...combinations.map((categories, index) => ({
    ...validEntry, legacyProfileKey: String(index), categories, capabilities,
  }))));
  for (const [index, categories] of combinations.entries()) {
    const result = Mapping.resolveLegacyPermissionMapping(row({ us_nivel: String(index) }), map);
    const expected = LEGACY_ACCESS_ROLE_KEYS.filter((role) => categories.split("+").some(
      (code) => Mapping.LEGACY_PROFILE_CATEGORY_ROLES[code as keyof typeof Mapping.LEGACY_PROFILE_CATEGORY_ROLES] === role,
    ));
    assert.equal(result.resolved, true, categories);
    assert.deepEqual(result.roleKeys, expected, categories);
  }
});
