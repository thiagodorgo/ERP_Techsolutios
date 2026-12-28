import assert from "node:assert/strict";
import test from "node:test";

import { LEGACY_ACCESS_ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/legacy-access.catalog.js";
import { canActOnTitle } from "../src/modules/financial-titles/financial-title.access.js";
import {
  parseLegacyProfileMap,
  resolveLegacyPermissionMapping,
} from "../src/modules/legacy-import/legacy-permission-mapping.js";
import { convertLegacyProfileMapInput } from "../src/modules/legacy-import/legacy-profile-map-input.js";
import { LEGACY_USER_COLUMNS, type LegacyUserRow } from "../src/modules/legacy-import/legacy-user-reconciliation.js";

const company = {
  legacyProfileKey: "perfil-sintetico",
  userKind: "empresa",
  categories: "CONS+FISCV+TIT",
  capabilities: ["F06", "F07"],
  undetermined: ["F10", "F11"],
} as const;

const authority = {
  legacyProfileKey: company.legacyProfileKey,
  userKind: "autoridade",
  categories: "AUT",
  capabilities: [],
  undetermined: [],
} as const;

const artifact = {
  version: "  mapa-sintetico-2812-v7  ",
  approvedByRole: "group_admin",
  entries: [company, authority],
} as const;

test("T-2812-M11-1: separa mesmo perfil por tipo, retém F10 e preserva somente contas a pagar", () => {
  const input = convertLegacyProfileMapInput(artifact);
  assert.equal(input.version, artifact.version);
  assert.equal(input.approvedByRole, artifact.approvedByRole);
  assert.equal(company.categories, "CONS+FISCV+TIT");

  const map = parseLegacyProfileMap(input);
  assert.equal(map.entries.size, 2);
  assert.deepEqual(map.entries.get("company:perfil-sintetico"), {
    ...company,
    userKind: "company",
    categories: ["CONS", "PAGAR"],
  });
  assert.deepEqual(map.entries.get("authority:perfil-sintetico"), {
    ...authority,
    userKind: "authority",
    categories: ["AUT"],
  });

  const emptyRow = Object.fromEntries(LEGACY_USER_COLUMNS.map((column) => [column, null])) as LegacyUserRow;
  const row = { ...emptyRow, us_nivel: company.legacyProfileKey };
  const mapping = resolveLegacyPermissionMapping(row, map);
  assert.equal(mapping.resolved, true);
  assert.deepEqual(mapping.roleKeys, ["legacy_consultation"]);
  assert.deepEqual(mapping.withheldCapabilities, ["F10", "F11"]);
  const permissions = [
    ...mapping.roleKeys.flatMap((role) => LEGACY_ACCESS_ROLE_PERMISSIONS[role]),
    ...mapping.permissionKeys,
  ];
  assert.equal(permissions.includes("fiscal_documents:read"), false);
  for (const action of ["read", "create", "update"] as const) {
    assert.equal(canActOnTitle({ permissions }, action, "payable"), true, action);
    assert.equal(canActOnTitle({ permissions }, action, "receivable"), false, action);
  }

  const authorityMapping = resolveLegacyPermissionMapping({ ...row, us_autoridade: 1 }, map);
  assert.equal(authorityMapping.issue, "authority_portal_only");
  assert.equal(authorityMapping.portalSuggested, true);
  assert.deepEqual(authorityMapping.permissionKeys, []);
});

test("T-2812-M11-1: mantém FISCV e TIT com as letras certas que os sustentam", () => {
  const entries = [{
    ...company,
    capabilities: ["F01", "F02", "F04", "F06", "F07", "F09", "F10"],
    undetermined: ["F11"],
  }];
  const map = parseLegacyProfileMap(convertLegacyProfileMapInput({ ...artifact, entries }));
  assert.deepEqual(map.entries.get("company:perfil-sintetico")?.categories, ["CONS", "FISCV", "TIT"]);
});

test("T-2812-M11-1: recusa tipo ausente ou desconhecido e duplicata no mesmo tipo", () => {
  for (const userKind of [undefined, ""]) {
    const entries = [{ ...company, userKind }];
    assert.throws(() => convertLegacyProfileMapInput({ ...artifact, entries }), {
      message: "legacy_profile_map_user_kind_invalid",
    });
  }

  const entries = [company, { ...company, legacyProfileKey: " perfil-sintetico " }];
  assert.throws(() => convertLegacyProfileMapInput({ ...artifact, entries }), {
    message: "legacy_profile_map_duplicate_entry",
  });
});

test("T-2812-M11-1: recusa versão e aprovação ausentes ou inválidas", () => {
  for (const metadata of [
    { version: undefined },
    { version: " " },
    { approvedByRole: undefined },
    { approvedByRole: "organization_admin" },
  ]) {
    assert.throws(() => convertLegacyProfileMapInput({ ...artifact, ...metadata }), {
      message: "legacy_profile_map_unapproved",
    });
  }
});

test("T-2812-M11-1: exige os dois vetores e deixa o parser recusar sobreposição ou letra inválida", () => {
  for (const letters of [
    { capabilities: undefined },
    { undetermined: undefined },
    { undetermined: ["F06"] },
    { undetermined: ["invalida"] },
  ]) {
    const entries = [{ ...company, categories: "CONS", ...letters }];
    assert.throws(() => convertLegacyProfileMapInput({ ...artifact, entries }), {
      message: "legacy_profile_map_capability_invalid",
    });
  }
});

test("T-2812-M11-1: recusa PAGAR quando faltam letras certas de contas a pagar", () => {
  const entries = [{ ...company, categories: "CONS+PAGAR", capabilities: [] }];
  assert.throws(() => convertLegacyProfileMapInput({ ...artifact, entries }), {
    message: "legacy_profile_map_permission_unbacked:financial_payables:read",
  });
});
