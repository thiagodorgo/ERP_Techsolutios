import { isDeepStrictEqual } from "node:util";

import type { LegacyAccessRole } from "../core-saas/permissions/legacy-access.catalog.js";
import {
  normalizeLegacyProfileKey,
  parseLegacyProfileMap,
  type LegacyProfileMapInput,
} from "./legacy-permission-mapping.js";
import {
  LEGACY_USER_RECONCILIATION_STATUSES,
  type LegacyUserDecision,
} from "./legacy-user-reconciliation.js";

type Location = {
  readonly unitId: string;
  readonly yardId: string | null;
};

type Disposition = Location & {
  readonly decision: Pick<LegacyUserDecision,
    "sourceKey" | "status" | "reason" | "nextAction" | "permissionMappingVersion"
    | "permissionMappingIssue" | "withheldCapabilities" | "mappedRoleKeys" | "mappedPermissionKeys">;
  readonly humanReview?: {
    readonly auditRef: string;
    readonly confirmedRoleKeys: readonly LegacyAccessRole[];
  };
};

export type LegacyUserReconciliationTrial = {
  readonly importBatchId: string;
  readonly sourceBatchId: string;
  readonly dictionaryVersion: string;
  readonly profileMap: LegacyProfileMapInput;
  readonly dispositions: readonly Disposition[];
};

type RequiredRole = Location & { readonly roleKey: LegacyAccessRole };

function mapContract(input: LegacyProfileMapInput) {
  const parsed = parseLegacyProfileMap(input);
  const entries = new Map(input.entries.map((entry) => {
    const key = `${entry.userKind}:${normalizeLegacyProfileKey(entry.legacyProfileKey)}`;
    const normalized = parsed.entries.get(key)!;
    return [key, {
      categories: [...normalized.categories].sort(),
      capabilities: [...normalized.capabilities].sort(),
      undetermined: [...normalized.undetermined].sort(),
    }] as const;
  }));
  return { version: parsed.version, entries };
}

function projectDisposition(
  { unitId, yardId, decision, humanReview }: Disposition,
  mapVersion: string,
  reviewRefs: Set<string>,
) {
  if (!LEGACY_USER_RECONCILIATION_STATUSES.includes(decision.status)
    || !decision.reason.trim() || !decision.nextAction.trim()) {
    throw new Error("legacy_receipt_disposition_invalid");
  }
  if (decision.permissionMappingVersion !== mapVersion) {
    throw new Error("legacy_receipt_disposition_map_mismatch");
  }
  if (humanReview) {
    const auditRef = humanReview.auditRef.trim();
    if (!auditRef) throw new Error("legacy_receipt_review_ref_required");
    if (reviewRefs.has(auditRef)) throw new Error("legacy_receipt_review_ref_reused");
    reviewRefs.add(auditRef);
  }
  return {
    sourceKey: decision.sourceKey,
    unitId,
    yardId,
    status: decision.status,
    reason: decision.reason,
    nextAction: decision.nextAction,
    mappingIssue: decision.permissionMappingIssue,
    withheldCapabilities: [...decision.withheldCapabilities].sort(),
    suggestedRoleKeys: [...decision.mappedRoleKeys].sort(),
    suggestedPermissionKeys: [...decision.mappedPermissionKeys].sort(),
    reviewed: humanReview !== undefined,
    confirmedRoleKeys: [...new Set(humanReview?.confirmedRoleKeys ?? [])].sort(),
  };
}

function indexTrial(
  trial: LegacyUserReconciliationTrial,
  expectedOrigins: ReadonlySet<string>,
  mapVersion: string,
  reviewRefs: Set<string>,
) {
  const byOrigin = new Map<string, ReturnType<typeof projectDisposition>>();
  for (const disposition of trial.dispositions) {
    const { sourceKey } = disposition.decision;
    if (!expectedOrigins.has(sourceKey)) throw new Error("legacy_receipt_origin_unexpected");
    if (byOrigin.has(sourceKey)) throw new Error("legacy_receipt_origin_repeated");
    byOrigin.set(sourceKey, projectDisposition(disposition, mapVersion, reviewRefs));
  }
  if (byOrigin.size !== expectedOrigins.size) throw new Error("legacy_receipt_origin_missing");
  return byOrigin;
}

/** Compara evidências de dois ensaios, com o inventário de origens independente dos resultados. */
export function buildLegacyUserReconciliationReceipt(input: {
  readonly expectedSourceKeys: readonly string[];
  readonly requiredRoles: readonly RequiredRole[];
  readonly trials: readonly [LegacyUserReconciliationTrial, LegacyUserReconciliationTrial];
}) {
  const [first, second] = input.trials;
  if (!first.importBatchId.trim() || !second.importBatchId.trim()
    || first.importBatchId.trim() === second.importBatchId.trim()) {
    throw new Error("legacy_receipt_distinct_batches_required");
  }
  if (!first.sourceBatchId.trim() || first.sourceBatchId !== second.sourceBatchId) {
    throw new Error("legacy_receipt_source_batch_mismatch");
  }
  if (!first.dictionaryVersion.trim() || first.dictionaryVersion !== second.dictionaryVersion) {
    throw new Error("legacy_receipt_dictionary_mismatch");
  }

  const firstMap = mapContract(first.profileMap);
  const secondMap = mapContract(second.profileMap);
  if (firstMap.version !== secondMap.version || !isDeepStrictEqual(firstMap.entries, secondMap.entries)) {
    throw new Error("legacy_receipt_map_mismatch");
  }

  const expectedOrigins = new Set(input.expectedSourceKeys);
  if (expectedOrigins.size !== input.expectedSourceKeys.length
    || input.expectedSourceKeys.some((key) => !key.trim())) {
    throw new Error("legacy_receipt_origin_manifest_invalid");
  }

  const reviewRefs = new Set<string>();
  const firstByOrigin = indexTrial(first, expectedOrigins, firstMap.version, reviewRefs);
  const secondByOrigin = indexTrial(second, expectedOrigins, secondMap.version, reviewRefs);
  if (!isDeepStrictEqual(firstByOrigin, secondByOrigin)) {
    throw new Error("legacy_receipt_disposition_mismatch");
  }

  // As disposições e os totais coincidem nos dois ensaios.
  const dispositions = [...expectedOrigins].sort().map((key) => firstByOrigin.get(key)!);
  const awaitingInvitation = dispositions.filter(({ status }) => status === "awaiting_invitation").length;
  const coveredRoles = new Set(dispositions.filter(({ status }) => status === "awaiting_invitation").flatMap(({ unitId, yardId, confirmedRoleKeys }) =>
    confirmedRoleKeys.map((roleKey) => JSON.stringify([unitId, yardId, roleKey])),
  ));

  return {
    sourceBatchId: first.sourceBatchId,
    importBatchIds: [first.importBatchId, second.importBatchId],
    dictionaryVersion: first.dictionaryVersion,
    permissionMappingVersion: firstMap.version,
    dispositions,
    counts: {
      classified: dispositions.length,
      reviewed: dispositions.filter(({ reviewed }) => reviewed).length,
      awaitingInvitation,
      retained: dispositions.length - awaitingInvitation,
      missing: 0,
    },
    uncoveredRequiredRoles: input.requiredRoles.flatMap(({ unitId, yardId, roleKey }) =>
      coveredRoles.has(JSON.stringify([unitId, yardId, roleKey])) ? [] : [{ unitId, yardId, roleKey }],
    ),
  };
}
