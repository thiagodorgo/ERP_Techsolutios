import {
  LEGACY_ACCESS_ROLE_KEYS,
  LEGACY_ACCESS_ROLE_PERMISSIONS,
  LEGACY_FIXED_ACCESS_PROFILES,
  type LegacyAccessRole,
} from "../core-saas/permissions/legacy-access.catalog.js";
import type { LegacyUserRow } from "./legacy-user-reconciliation.js";

export function isLegacyAuthorityUser(row: Pick<LegacyUserRow, "us_autoridade">): boolean {
  const authorityId = typeof row.us_autoridade === "string" ? row.us_autoridade.trim() : row.us_autoridade;
  return authorityId != null && authorityId !== "" && authorityId !== 0 && authorityId !== "0";
}

export const LEGACY_PROFILE_CATEGORY_ROLES = Object.freeze({
  CONS: "legacy_consultation",
  CGER: "legacy_management_consultation",
  OPER: "legacy_yard_operator",
  LIB: "legacy_release_operator",
  SUP: "legacy_yard_supervisor",
  GEST: "legacy_unit_manager",
  GESTA: "legacy_unit_authority_manager",
  FIN: "legacy_finance",
  ANUL: "legacy_complement_void_impound",
  EST: "legacy_complement_revert_release",
  NFE: "legacy_complement_issue_fiscal_document",
  FISC: "legacy_complement_manage_fiscal_documents",
  FISCV: "legacy_complement_read_fiscal_documents",
  TIT: "legacy_complement_manage_financial_titles",
  USR: "legacy_complement_manage_users",
  NOT: "legacy_complement_notify_presentations",
  VEIC: "legacy_complement_transport_authorizations",
  REL: "legacy_complement_management_reports",
  AUT: null,
  PAGAR: null,
} as const satisfies Record<string, LegacyAccessRole | null>);

export const LEGACY_PROFILE_CATEGORY_PERMISSIONS = Object.freeze({
  PAGAR: Object.freeze([
    "financial_payables:read",
    "financial_payables:create",
    "financial_payables:update",
    "suppliers:read",
    "suppliers:create",
    "suppliers:update",
  ] as const),
});

type CategoryCode = keyof typeof LEGACY_PROFILE_CATEGORY_ROLES;
type CapabilityGroups = readonly (readonly string[])[];

export const LEGACY_PERMISSION_BACKING: Readonly<Partial<Record<string, CapabilityGroups>>> = Object.freeze({
  "financial_titles:read": [["F01", "F06"], ["F04", "F09"]],
  "financial_titles:create": [["F02", "F07"]],
  "financial_titles:update": [["F02", "F07"]],
  "financial_titles:delete": [["F02", "F07"]],
  "financial_payables:read": [["F06"], ["F09"]],
  "financial_payables:create": [["F07"]],
  "financial_payables:update": [["F07"]],
  "financial_entries:read": [["F04"], ["F09"]],
  "financial_entries:create": [["F03", "F08"]],
  "financial_entries:update": [["F05"]],
  "financial_entries:reverse": [["F05"]],
  "financial_accounts:read": [["K02v"]],
  "financial_accounts:create": [["K02m"]],
  "financial_accounts:update": [["K02m"]],
  "financial_categories:read": [["K03v"], ["K05v"]],
  "financial_categories:create": [["K03m"], ["K05m"]],
  "financial_categories:update": [["K03m"], ["K05m"]],
  "cost_centers:create": [["K04m"]],
  "cost_centers:update": [["K04m"]],
  "charging:read": [["P08"]],
  "charging:project": [["P08"]],
  "charging:create": [["P05"]],
  "charging:online_payment": [["P09"]],
  "charging:settle": [["P09"]],
  "charging:reverse_settlement": [["P14"]],
  "impound_payments:read": [["P08"]],
  "impound_payments:requery": [["P08"]],
  "impound_payments:cancel": [["P14"]],
  "fiscal_documents:read": [["F10"]],
  "fiscal_documents:issue": [["P13"]],
  "legacy_archive:read_financial": [["F04"], ["F09"], ["F10"]],
  "price_tables:create": [["T02"], ["C09m"]],
  "price_tables:update": [["T02"], ["C09m"]],
  "tariffs:create": [["T02"]],
  "tariffs:update": [["T02"], ["T03"]],
  "release:revert": [["P14"]],
  "impound:void": [["P15"]],
  "users.manage": [["U02"]],
  "roles.manage": [["U05"]],
  "late_entry:grant": [["U04"]],
});

for (const groups of Object.values(LEGACY_PERMISSION_BACKING)) {
  if (!groups) continue;
  for (const group of groups) Object.freeze(group);
  Object.freeze(groups);
}

// Chaves do sistema novo sem letra no legado, restritas às categorias do catálogo.
export const LEGACY_PERMISSIONS_WITHOUT_LEGACY_ORIGIN = Object.freeze({
  "charging:entry_items": Object.freeze(["OPER", "LIB", "SUP", "GEST", "GESTA"] as const),
  "charging:cash_out": Object.freeze(["LIB", "SUP", "GEST"] as const),
  "charging:cash_out_approve": Object.freeze(["SUP", "GEST"] as const),
  // D-DONO-0101: o Financeiro consulta os cheques dos pátios do seu alcance; o velho não separa letra para cheque.
  "cheques:read": Object.freeze(["FIN"] as const),
} satisfies Record<string, readonly CategoryCode[]>);

const permissionsWithoutLegacyOrigin: Readonly<Partial<Record<string, readonly CategoryCode[]>>> =
  LEGACY_PERMISSIONS_WITHOUT_LEGACY_ORIGIN;

// Chave que tem letra no legado, mas que o sistema novo dá a mais uma categoria por decisão do dono
// (D-DONO-0101-FINANCEIRO-CONSULTA-FICHA: o Financeiro lê a guia de débitos da ficha). As outras categorias seguem exigindo a letra.
const permissionsGrantedByDecision: Readonly<Partial<Record<string, readonly CategoryCode[]>>> = Object.freeze({
  "charging:read": Object.freeze(["FIN"] as const),
  // D-DONO-0101: o Financeiro é responsável pelo caixa nos pátios do seu alcance.
  "charging:settle": Object.freeze(["FIN"] as const),
});

export const LEGACY_PERMISSION_MAPPING_ISSUES = [
  "map_missing", "map_not_validated", "legacy_profile_missing", "legacy_profile_unmapped",
  "authority_portal_only", "mapping_row_mismatch",
] as const;

export type LegacyProfileMapInput = {
  readonly version: string;
  readonly approvedByRole: string;
  readonly entries: readonly {
    readonly legacyProfileKey: unknown;
    readonly userKind: unknown;
    readonly categories: unknown;
    readonly capabilities: unknown;
    readonly undetermined: unknown;
  }[];
};

type LegacyProfileMapEntry = {
  readonly legacyProfileKey: string;
  readonly userKind: "company" | "authority";
  readonly categories: readonly CategoryCode[];
  readonly capabilities: readonly string[];
  readonly undetermined: readonly string[];
};

export type LegacyProfileMap = {
  readonly version: string;
  readonly approvedByRole: "group_admin";
  readonly entries: Readonly<Pick<ReadonlyMap<string, LegacyProfileMapEntry>, "get" | "size" | "values">>;
};

const VALIDATED_MAPS = new WeakSet<LegacyProfileMap>();
const ISSUED = new WeakSet<LegacyPermissionMapping>();

export type LegacyPermissionMapping = {
  readonly sourceKey: string | null;
  readonly legacyProfileKey: string | null;
  readonly userKind: "company" | "authority";
  readonly version: string | null;
  readonly resolved: boolean;
  readonly issue: (typeof LEGACY_PERMISSION_MAPPING_ISSUES)[number] | null;
  readonly roleKeys: readonly LegacyAccessRole[];
  readonly permissionKeys: readonly string[];
  readonly withheldCapabilities: readonly string[];
  readonly portalSuggested: boolean;
};

export function isIssuedLegacyPermissionMapping(value: unknown): value is LegacyPermissionMapping {
  return typeof value === "object" && value !== null && ISSUED.has(value as LegacyPermissionMapping);
}

export function resolveLegacyPermissionMapping(
  row: LegacyUserRow,
  map: LegacyProfileMap | undefined | null,
): LegacyPermissionMapping {
  const userKind = isLegacyAuthorityUser(row) ? "authority" : "company";
  const sourceKey = typeof row.us_id === "string" ? row.us_id.trim() || null : null;
  const legacyProfileKey = normalizeLegacyProfileKey(row.us_nivel);
  const emit = (result: LegacyPermissionMapping): LegacyPermissionMapping => {
    Object.freeze(result.roleKeys);
    Object.freeze(result.permissionKeys);
    Object.freeze(result.withheldCapabilities);
    Object.freeze(result);
    ISSUED.add(result);
    return result;
  };
  const unresolved = (issue: LegacyPermissionMapping["issue"], version: string | null = null) => emit({
    sourceKey, legacyProfileKey, userKind, version, resolved: false, issue,
    roleKeys: [], permissionKeys: [], withheldCapabilities: [], portalSuggested: false,
  });

  if (!map) return unresolved("map_missing");
  if (!VALIDATED_MAPS.has(map)) return unresolved("map_not_validated");
  if (legacyProfileKey === null) return unresolved("legacy_profile_missing", map.version);
  const entry = map.entries.get(`${userKind}:${legacyProfileKey}`);
  if (!entry) return unresolved("legacy_profile_unmapped", map.version);

  const { roleKeys, permissionKeys } = profileAccess(entry);
  const withheldCapabilities = ["F10", "F11"].filter((letter) =>
    entry.undetermined.includes(letter) || (letter === "F11" && entry.capabilities.includes(letter)),
  );
  return emit({
    sourceKey, legacyProfileKey, userKind, version: map.version,
    resolved: roleKeys.length > 0,
    issue: roleKeys.length > 0 ? null : "authority_portal_only",
    roleKeys,
    permissionKeys,
    withheldCapabilities,
    portalSuggested: entry.categories.includes("AUT"),
  });
}

function profileAccess(entry: LegacyProfileMapEntry) {
  const roles = new Set(entry.categories.map((code) => LEGACY_PROFILE_CATEGORY_ROLES[code]));
  const roleKeys = LEGACY_ACCESS_ROLE_KEYS.filter((role) => roles.has(role));
  const permissionKeys = roleKeys.length > 0 && entry.categories.includes("PAGAR")
    ? [...LEGACY_PROFILE_CATEGORY_PERMISSIONS.PAGAR] : [];
  return { roleKeys, permissionKeys };
}

export function approvedCompanyProfiles(map: LegacyProfileMap | undefined) {
  if (!map || !VALIDATED_MAPS.has(map)) return [];
  return [...map.entries.values()]
    .filter((entry) => entry.userKind === "company")
    .map((entry) => ({ legacyProfileKey: entry.legacyProfileKey, ...profileAccess(entry) }));
}

const PRINCIPAL_ROLES = new Set<LegacyAccessRole>(
  LEGACY_FIXED_ACCESS_PROFILES.filter((profile) => profile.kind === "principal").map((profile) => profile.key),
);

export function normalizeLegacyProfileKey(value: unknown): string | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return String(value);
  return typeof value === "string" ? value.trim() || null : null;
}

export function isGuardedLegacyPermission(permission: string): boolean {
  return /^(financial_|charging:|cheques:|fiscal_documents:|impound_payments:)/.test(permission)
    || /^(cost_centers|price_tables|tariffs):(create|update|delete)$/.test(permission)
    || /:(delete|void|cancel|revoke)$/.test(permission)
    || permission === "legacy_archive:read_financial"
    || permission === "users.manage"
    || permission === "roles.manage"
    || permission === "late_entry:grant"
    || permission === "release:revert";
}

function isCategoryCode(code: string): code is CategoryCode {
  return Object.hasOwn(LEGACY_PROFILE_CATEGORY_ROLES, code);
}

function parseCategories(value: unknown): CategoryCode[] {
  const rawCodes = typeof value === "string" ? value.split("+") : value;
  if (!Array.isArray(rawCodes) || rawCodes.length === 0) throw new Error("legacy_profile_map_code_unknown");

  const codes: CategoryCode[] = [];
  for (const rawCode of rawCodes) {
    const code = typeof rawCode === "string" ? rawCode.trim() : "";
    if (code === "ADM") throw new Error("legacy_profile_map_admin_not_inferred");
    if (!isCategoryCode(code)) throw new Error("legacy_profile_map_code_unknown");
    codes.push(code);
  }
  return codes;
}

function parseCapabilities(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error("legacy_profile_map_capability_invalid");

  const letters: string[] = [];
  for (const letter of value) {
    if (typeof letter !== "string" || !/^[A-Z][0-9]{2}[vm]?$/.test(letter)) {
      throw new Error("legacy_profile_map_capability_invalid");
    }
    letters.push(letter);
  }
  return letters;
}

function isBacked(permission: string, capabilities: readonly string[]): boolean {
  return LEGACY_PERMISSION_BACKING[permission]?.some(
    (group) => group.every((letter) => capabilities.includes(letter)),
  ) ?? false;
}

export function parseLegacyProfileMap(input: LegacyProfileMapInput): LegacyProfileMap {
  const version = typeof input?.version === "string" ? input.version.trim() : "";
  if (!version || input.approvedByRole !== "group_admin" || !Array.isArray(input.entries)) {
    throw new Error("legacy_profile_map_unapproved");
  }

  const entries = new Map<string, LegacyProfileMapEntry>();
  for (const entry of input.entries) {
    const userKind = entry?.userKind;
    if (userKind !== "company" && userKind !== "authority") throw new Error("legacy_profile_map_user_kind_invalid");

    const legacyProfileKey = normalizeLegacyProfileKey(entry.legacyProfileKey);
    if (legacyProfileKey === null) throw new Error("legacy_profile_map_profile_key_invalid");

    const key = `${userKind}:${legacyProfileKey}`;
    if (entries.has(key)) throw new Error("legacy_profile_map_duplicate_entry");

    const codes = parseCategories(entry.categories);
    const capabilities = parseCapabilities(entry.capabilities);
    const undetermined = parseCapabilities(entry.undetermined);
    if (undetermined.some((letter) => capabilities.includes(letter))) {
      throw new Error("legacy_profile_map_capability_invalid");
    }

    let hasPrincipal = false;
    for (const code of codes) {
      const role = LEGACY_PROFILE_CATEGORY_ROLES[code];
      if (role !== null && PRINCIPAL_ROLES.has(role)) hasPrincipal = true;

      const permissions = code === "PAGAR"
        ? LEGACY_PROFILE_CATEGORY_PERMISSIONS.PAGAR
        : role === null ? [] : LEGACY_ACCESS_ROLE_PERMISSIONS[role];
      for (const permission of permissions) {
        if (!isGuardedLegacyPermission(permission) || permissionsWithoutLegacyOrigin[permission]?.includes(code)) continue;
        if (permissionsGrantedByDecision[permission]?.includes(code)) continue;
        if (!isBacked(permission, capabilities)) throw new Error(`legacy_profile_map_permission_unbacked:${permission}`);
      }
    }

    if (codes.includes("GESTA") && userKind !== "authority") throw new Error("legacy_profile_map_authority_variant_for_company");
    if (!hasPrincipal && codes.some((code) => code !== "AUT")) {
      throw new Error("legacy_profile_map_complement_without_principal");
    }

    entries.set(key, Object.freeze({
      legacyProfileKey,
      userKind,
      categories: Object.freeze(codes),
      capabilities: Object.freeze(capabilities),
      undetermined: Object.freeze(undetermined),
    }));
  }

  // Mantém o Map inacessível a alterações após validar o artefato.
  const map = Object.freeze({
    version,
    approvedByRole: input.approvedByRole,
    entries: Object.freeze({
      get: (key: string) => entries.get(key),
      size: entries.size,
      values: () => entries.values(),
    }),
  });
  VALIDATED_MAPS.add(map);
  return map;
}
