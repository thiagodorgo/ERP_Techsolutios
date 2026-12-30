import { createHash } from "node:crypto";
import { z } from "zod";

import { LEGACY_ACCESS_ROLE_PERMISSIONS } from "../core-saas/permissions/legacy-access.catalog.js";
import { PLATFORM_ONLY_SCREEN_KEYS } from "../core-saas/permissions/fleet-grant-authority.js";
import type { LegacyArchiveJsonValue } from "../legacy-archive/legacy-archive.types.js";
import {
  isIssuedLegacyPermissionMapping,
  isLegacyAuthorityUser,
  normalizeLegacyProfileKey,
  type LegacyPermissionMapping,
} from "./legacy-permission-mapping.js";

export const LEGACY_USER_COLUMNS = [
  "us_id", "us_cod", "us_nome", "us_email", "us_status", "us_fantasia", "us_id_depto",
  "us_nivel", "us_empresa", "us_empresa_acesso", "us_patio", "us_setor", "us_delegacia",
  "us_auto_socorro", "us_autoridade", "us_uop", "us_motorista", "us_id_s2p", "us_senha",
  "us_depto", "us_func", "us_apagado", "us_oculto", "us_liberar", "us_key",
  "us_recuperar_senha", "us_date_rec_senha", "us_emite_bloq",
] as const;

export type LegacyUserColumn = (typeof LEGACY_USER_COLUMNS)[number];
export type LegacyUserRow = Readonly<Record<LegacyUserColumn, unknown>>;

export const LEGACY_USER_RECONCILIATION_STATUSES = [
  "awaiting_invitation", "blocked_historical", "identity_pending", "permission_pending",
  "scope_pending", "authority_review",
] as const;
export type LegacyUserReconciliationStatus = (typeof LEGACY_USER_RECONCILIATION_STATUSES)[number];

export type LegacyUserContext = {
  readonly cutoverAt: Date;
  readonly businessTimeZone: string;
  readonly activityEvidence?: { readonly occurredAt: Date; readonly sourceRef: string; readonly unambiguous: boolean };
  readonly organizationMapping?: { readonly version: string; readonly approvedByRole: "group_admin"; readonly bothCompaniesResolved: boolean };
  readonly permissionMapping: LegacyPermissionMapping;
  readonly operationalScopeResolved: boolean;
  readonly duplicateNormalizedEmail?: boolean;
};

export type LegacyUserDecision = {
  readonly sourceKey: string;
  readonly name: string | null;
  readonly normalizedEmail: string | null;
  readonly status: LegacyUserReconciliationStatus;
  readonly reason: string;
  readonly nextAction: string;
  readonly cutoffAt: Date;
  readonly lastActivityAt: Date | null;
  readonly activitySourceRef: string | null;
  readonly organizationMappingVersion: string | null;
  readonly legacyProfileKey: string | null;
  readonly permissionMappingVersion: LegacyPermissionMapping["version"];
  readonly permissionMappingIssue: LegacyPermissionMapping["issue"];
  readonly withheldCapabilities: LegacyPermissionMapping["withheldCapabilities"];
  readonly mappedRoleKeys: LegacyPermissionMapping["roleKeys"];
  readonly mappedPermissionKeys: LegacyPermissionMapping["permissionKeys"];
  readonly isAuthority: boolean;
  readonly historicalPayload: Readonly<Record<string, LegacyArchiveJsonValue>>;
};

export const legacyUserPermissionReview = z.object({
  sheet_version: z.string().regex(/^[a-f0-9]{64}$/),
  permissions: z.array(z.object({
    key: z.string().min(1),
    decision: z.enum(["approved", "denied"]),
  })),
}).refine(({ permissions }) => new Set(permissions.map(({ key }) => key)).size === permissions.length);

export type LegacyUserPermissionReview = z.infer<typeof legacyUserPermissionReview>;

const recordedPermissionReview = z.object({
  source_key_ref: z.string(),
  decided_at: z.string().datetime(),
  actor_user_id: z.string().min(1),
  review: legacyUserPermissionReview,
});

export function legacyUserReviewState(input: {
  readonly sheet: {
    readonly version: string;
    readonly permissions: readonly string[];
    readonly complete: boolean;
    readonly meetsCriteria: boolean;
  } | null;
  readonly sourceRef: string;
  readonly decisions: readonly unknown[];
  readonly requiresReview: boolean;
  readonly issueState: string | null;
  readonly linked: boolean;
}) {
  const { sheet, sourceRef, decisions, requiresReview, issueState, linked } = input;
  const permissions = new Set(sheet?.permissions);
  const recorded = sheet?.complete ? decisions.map((item) => recordedPermissionReview.safeParse(item))
    .find((item) => item.success && item.data.source_key_ref === sourceRef &&
      item.data.review.sheet_version === sheet.version &&
      item.data.review.permissions.length === permissions.size &&
      item.data.review.permissions.every(({ key }) => permissions.has(key))) : undefined;
  const decision = recorded?.success ? recorded.data : undefined;

  if (requiresReview && !decision) {
    return { state: "waiting", queue: issueState === null ? "create" : issueState === "open" ? "keep" : "reopen" } as const;
  }
  return {
    state: linked ? "active" : sheet?.complete && sheet.meetsCriteria ? "eligible" : "waiting",
    queue: decision && issueState === "open" ? "close" : "none",
    decision,
  } as const;
}

export function legacyUserPermissionSheet(origin: LegacyUserDecision) {
  const permissions = [...new Set([
    ...origin.mappedRoleKeys.flatMap((role) => LEGACY_ACCESS_ROLE_PERMISSIONS[role]),
    ...origin.mappedPermissionKeys,
  ])].filter((key) => !PLATFORM_ONLY_SCREEN_KEYS.includes(key)).sort();
  const permissionSheet = {
    sourceKey: origin.sourceKey,
    email: origin.normalizedEmail,
    organization: origin.organizationMappingVersion,
    profile: origin.legacyProfileKey,
    mapping: origin.permissionMappingVersion,
    mappingIssue: origin.permissionMappingIssue,
    roles: [...origin.mappedRoleKeys].sort(),
    permissions,
    withheld: [...origin.withheldCapabilities].sort(),
  };
  return { version: createHash("sha256").update(JSON.stringify(permissionSheet)).digest("hex"), permissions };
}

export function isLegacyUserAuthorityReviewReason(reason: string): boolean {
  return reason.split(";").some((part) =>
    part === "authority_without_recent_proof" || part === "authority_requires_individual_review");
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const REDACTED = new Set<LegacyUserColumn>(["us_senha", "us_key", "us_recuperar_senha"]);

export function assertLegacyUserManifest(actual: readonly string[]): void {
  const expected = new Set<string>(LEGACY_USER_COLUMNS);
  const received = new Set(actual);
  const missing = LEGACY_USER_COLUMNS.filter((column) => !received.has(column));
  const unknown = [...received].filter((column) => !expected.has(column)).sort();
  if (actual.length !== LEGACY_USER_COLUMNS.length || received.size !== expected.size || missing.length || unknown.length) {
    throw new Error(`legacy_user_manifest_mismatch:missing=${missing.join(",")};unknown=${unknown.join(",")}`);
  }
}

export function reconcileLegacyUser(row: LegacyUserRow, context: LegacyUserContext): LegacyUserDecision {
  assertLegacyUserManifest(Object.keys(row));
  assertValidInstant(context.cutoverAt, "cutover_at_invalid");
  assertTimeZone(context.businessTimeZone);
  const sourceKey = requiredString(row.us_id, "legacy_user_source_key_required");
  const name = optionalString(row.us_nome);
  const normalizedEmail = normalizeLegacyUserEmail(row.us_email);
  const cutoffAt = subtractCalendarMonths(context.cutoverAt, context.businessTimeZone, 6);
  const activity = context.activityEvidence;
  const activitySourceRef = activity?.unambiguous ? optionalString(activity.sourceRef) : null;
  const recent = Boolean(
    activity?.unambiguous
      && activitySourceRef
      && activity.occurredAt >= cutoffAt
      && activity.occurredAt <= context.cutoverAt,
  );
  const authority = isLegacyAuthorityUser(row);
  const organizationMappingApproved = Boolean(
    context.organizationMapping?.approvedByRole === "group_admin"
      && context.organizationMapping.bothCompaniesResolved
      && context.organizationMapping.version.trim(),
  );
  const organizationVersion = organizationMappingApproved ? context.organizationMapping!.version.trim() : null;
  const mapping = context.permissionMapping;
  const issuedMapping = isIssuedLegacyPermissionMapping(mapping) ? mapping : undefined;
  const ownMapping = issuedMapping && permissionMappingMatchesRow(row, sourceKey, issuedMapping) ? issuedMapping : undefined;
  const accepted = permissionMappingAccepted(row, sourceKey, mapping);
  const permissionMappingIssue = ownMapping ? ownMapping.issue : issuedMapping ? "mapping_row_mismatch" : "map_not_validated";
  const base = {
    sourceKey,
    name,
    normalizedEmail,
    cutoffAt,
    lastActivityAt: activity?.unambiguous && activitySourceRef ? activity.occurredAt : null,
    activitySourceRef,
    organizationMappingVersion: organizationVersion,
    legacyProfileKey: normalizeLegacyProfileKey(row.us_nivel),
    permissionMappingVersion: ownMapping?.version ?? null,
    permissionMappingIssue,
    withheldCapabilities: ownMapping?.withheldCapabilities ?? [],
    mappedRoleKeys: accepted ? mapping.roleKeys : [],
    mappedPermissionKeys: accepted ? mapping.permissionKeys : [],
    isAuthority: authority,
    historicalPayload: toHistoricalPayload(row),
  } as const;

  if (!name || !normalizedEmail || context.duplicateNormalizedEmail) {
    return decision(base, "identity_pending", !name ? "name_missing" : !normalizedEmail ? "email_invalid" : "email_duplicated", "review_identity");
  }
  if (activity?.unambiguous && !activitySourceRef) {
    return decision(base, "identity_pending", "activity_evidence_not_auditable", "review_identity");
  }
  if (!organizationMappingApproved) {
    return decision(base, "scope_pending", "organization_mapping_unresolved", "approve_organization_mapping");
  }
  const deleted = isMarked(row.us_apagado);
  const historical = deleted || !isMarked(row.us_status);
  const blockedAuthority = authority && historical;
  if (authority && !historical && !recent) {
    return decision(base, "authority_review", "authority_without_recent_proof", "review_authority_individually");
  }
  if (!permissionMappingAccepted(row, sourceKey, context.permissionMapping)) {
    if (!blockedAuthority) {
      return decision(base, "permission_pending", "permission_mapping_unresolved", "review_permissions");
    }
  }
  if (!blockedAuthority && !context.operationalScopeResolved) {
    return decision(base, "scope_pending", "operational_scope_unresolved", "review_operational_scope");
  }
  if (historical) {
    return decision(base, "blocked_historical", deleted ? "legacy_deleted" : "legacy_inactive", "request_reactivation_review");
  }
  if (!recent) {
    return decision(base, "blocked_historical", "outside_activity_window", "request_reactivation_review");
  }
  return decision(base, "awaiting_invitation", "eligible_recent_activity", "invite_in_m11_05");
}

type CutoverUserDecision =
  | { readonly kind: "existing_user" | "create_user"; readonly userId: string }
  | { readonly kind: "authority_review"; readonly reason: string; readonly writeHold: boolean }
  | { readonly kind: "hold"; readonly reason: string }
  | { readonly kind: "archive" | "replay" };

const AUTHORITY_WITHOUT_PROOF = "authority_without_recent_proof";
const AUTHORITY_REQUIRES_REVIEW = "authority_requires_individual_review";

export function decideCutoverUser(input: {
  readonly origin: LegacyUserDecision;
  readonly targetUserId: string;
  readonly existingUserId: string | null;
  readonly emailOwnerId: string | null;
  readonly previousHoldReason: string | null;
  readonly hasIndividualReview?: boolean;
}): CutoverUserDecision {
  const { origin, targetUserId, existingUserId, emailOwnerId, previousHoldReason } = input;
  if (!LEGACY_USER_RECONCILIATION_STATUSES.includes(origin.status)) {
    return { kind: "hold", reason: "legacy_user_status_unrecognized" };
  }

  const previousAuthorityHold = previousHoldReason === AUTHORITY_WITHOUT_PROOF
    || previousHoldReason === AUTHORITY_REQUIRES_REVIEW ? previousHoldReason : null;
  if (origin.status === "authority_review" || (origin.isAuthority && !input.hasIndividualReview)) {
    const reason = origin.status === "authority_review" ? origin.reason : AUTHORITY_REQUIRES_REVIEW;
    return { kind: "authority_review", reason: previousAuthorityHold ?? reason, writeHold: previousAuthorityHold === null };
  }

  const linkedUserId = existingUserId ?? (emailOwnerId === targetUserId ? targetUserId : null);
  if (linkedUserId) return { kind: "existing_user", userId: linkedUserId };

  if (previousAuthorityHold !== null) {
    return { kind: "authority_review", reason: previousAuthorityHold, writeHold: false };
  }
  if (previousHoldReason !== null) {
    return { kind: "replay" };
  }

  switch (origin.status) {
    case "identity_pending":
    case "scope_pending":
    case "permission_pending":
      return { kind: "hold", reason: origin.reason };
    case "awaiting_invitation":
      if (emailOwnerId) return { kind: "hold", reason: "email_conflicts_with_current_user" };
      if (origin.mappedRoleKeys.length === 0) return { kind: "hold", reason: "permission_mapping_unresolved" };
      return { kind: "create_user", userId: targetUserId };
    case "blocked_historical":
      return { kind: "archive" };
  }
}

function permissionMappingAccepted(row: LegacyUserRow, sourceKey: string, mapping: unknown): boolean {
  return isIssuedLegacyPermissionMapping(mapping)
    && mapping.resolved === true
    && mapping.roleKeys.length > 0
    && permissionMappingMatchesRow(row, sourceKey, mapping);
}

function permissionMappingMatchesRow(row: LegacyUserRow, sourceKey: string, mapping: LegacyPermissionMapping): boolean {
  return mapping.sourceKey === sourceKey
    && mapping.legacyProfileKey === normalizeLegacyProfileKey(row.us_nivel)
    && mapping.userKind === (isLegacyAuthorityUser(row) ? "authority" : "company");
}

export function reconcileLegacyUsers(
  rows: readonly LegacyUserRow[],
  contextFor: (row: LegacyUserRow) => Omit<LegacyUserContext, "duplicateNormalizedEmail">,
): readonly LegacyUserDecision[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const email = normalizeLegacyUserEmail(row.us_email);
    if (email) counts.set(email, (counts.get(email) ?? 0) + 1);
  }
  return rows.map((row) => {
    const email = normalizeLegacyUserEmail(row.us_email);
    return reconcileLegacyUser(row, { ...contextFor(row), duplicateNormalizedEmail: Boolean(email && (counts.get(email) ?? 0) > 1) });
  });
}

export function subtractCalendarMonths(instant: Date, timeZone: string, months: number): Date {
  assertValidInstant(instant, "instant_invalid");
  assertTimeZone(timeZone);
  const local = zonedParts(instant, timeZone);
  const monthIndex = local.year * 12 + local.month - 1 - months;
  const year = Math.floor(monthIndex / 12);
  const month = ((monthIndex % 12) + 12) % 12 + 1;
  const day = Math.min(local.day, new Date(Date.UTC(year, month, 0)).getUTCDate());
  const wallUtc = Date.UTC(year, month - 1, day, local.hour, local.minute, local.second, local.millisecond);
  let candidate = wallUtc - zoneOffsetMs(new Date(wallUtc), timeZone);
  candidate = wallUtc - zoneOffsetMs(new Date(candidate), timeZone);
  return new Date(candidate);
}

function decision(
  base: Omit<LegacyUserDecision, "status" | "reason" | "nextAction">,
  status: LegacyUserReconciliationStatus,
  reason: string,
  nextAction: string,
): LegacyUserDecision { return { ...base, status, reason, nextAction }; }

export function deterministicLegacyUserId(tenantId: string, sourceKey: string): string {
  const bytes = createHash("sha256").update(`patio_legacy:${tenantId}:usuarios:${sourceKey}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function toHistoricalPayload(row: LegacyUserRow): Readonly<Record<string, LegacyArchiveJsonValue>> {
  const payload: Record<string, LegacyArchiveJsonValue> = {};
  for (const column of LEGACY_USER_COLUMNS) {
    if (REDACTED.has(column)) continue;
    const value = row[column];
    if (value == null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") payload[column] = value ?? null;
    else if (value instanceof Date) payload[column] = value.toISOString();
    else payload[column] = String(value);
  }
  return Object.freeze(payload);
}

export function normalizeLegacyUserEmail(value: unknown): string | null {
  const email = optionalString(value)?.toLowerCase() ?? null;
  return email && EMAIL.test(email) ? email : null;
}
function optionalString(value: unknown): string | null { return typeof value === "string" && value.trim() ? value.trim() : null; }
function requiredString(value: unknown, reason: string): string { const result = optionalString(value); if (!result) throw new Error(reason); return result; }
function isMarked(value: unknown): boolean { return value === true || value === 1 || (typeof value === "string" && ["s", "sim", "1", "true"].includes(value.trim().toLowerCase())); }
function assertValidInstant(value: Date, reason: string): void { if (!(value instanceof Date) || Number.isNaN(value.getTime())) throw new Error(reason); }
function assertTimeZone(timeZone: string): void { try { new Intl.DateTimeFormat("en", { timeZone }).format(0); } catch { throw new Error("business_time_zone_invalid"); } }
function zonedParts(instant: Date, timeZone: string) {
  const values: Record<string, number> = {};
  const formatter = new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  for (const part of formatter.formatToParts(instant)) if (part.type !== "literal") values[part.type] = Number(part.value);
  return { year: values.year, month: values.month, day: values.day, hour: values.hour, minute: values.minute, second: values.second, millisecond: instant.getUTCMilliseconds() };
}
function zoneOffsetMs(instant: Date, timeZone: string): number {
  const parts = zonedParts(instant, timeZone);
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second, parts.millisecond) - instant.getTime();
}
