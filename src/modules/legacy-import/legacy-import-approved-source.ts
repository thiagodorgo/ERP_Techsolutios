import type { LegacyImportBatch } from "@prisma/client";

import {
  M01_HOLD_REASONS,
  M01_LOAD_CONTRACT_VERSION,
  M01_MODE_A_STATUS_CODES,
  M01_STATUS_MAP_VERSION,
  type M01StatusClass,
} from "./contracts/m01-load-contract.js";
import { LEGACY_DICTIONARY_EXPECTED_COUNTS } from "./dictionaries/index.js";
import type {
  LegacyImportApprovedM01Projection,
  LegacyImportApprovedSource,
  LegacyImportSourceApproval,
  SnapshotIdentity,
} from "./legacy-import-approved-source.port.js";
import type { CreateLegacyImportBatchInput } from "./legacy-import.types.js";

export const legacyImportSnapshotIdentityFields = [
  "sourceSystem", "sourceSnapshot", "extractorVersion", "transformerVersion", "dictionaryVersion", "scope",
] as const satisfies readonly (keyof SnapshotIdentity)[];

type SourceProblem = "source_unavailable" | "source_mismatch" | "m01_version_mismatch" | "m01_maps_incomplete";

export class LegacyImportApprovedSourceError extends Error {
  constructor(readonly reason: SourceProblem) {
    super(reason);
  }
}

export async function readLegacyImportSourceApproval(
  source: LegacyImportApprovedSource,
  tenantId: string,
): Promise<LegacyImportSourceApproval> {
  const approval = await source.findApproval(tenantId).catch(() => null);
  if (!approval) throw new LegacyImportApprovedSourceError("source_unavailable");
  if (approval.tenantId !== tenantId || !hasText(approval.reference) ||
      !hasText(approval.sourceOrganizationMapVersion) ||
      legacyImportSnapshotIdentityFields.some((field) => !hasText(approval[field]))) {
    throw new LegacyImportApprovedSourceError("source_mismatch");
  }
  return approval;
}

export function legacyImportBatchIdentityMismatch(
  batch: LegacyImportBatch,
  input: CreateLegacyImportBatchInput,
): string | undefined {
  const fields = {
    target_yard_legacy_id: input.targetYardLegacyId ?? null,
    source_organization_map_version: input.sourceOrganizationMapVersion ?? null,
    source_snapshot: input.sourceSnapshot,
    extractor_version: input.extractorVersion,
    transformer_version: input.transformerVersion,
    dictionary_version: input.dictionaryVersion,
    scope: input.scope,
  } as const;
  return (Object.keys(fields) as (keyof typeof fields)[]).find((field) => batch[field] !== fields[field]);
}

export function requireApprovedM01Projection(
  projection: LegacyImportApprovedM01Projection | undefined,
  cutoverDate: string | undefined,
): LegacyImportApprovedM01Projection {
  if (!projection) throw new LegacyImportApprovedSourceError("m01_maps_incomplete");
  if (projection.contractVersion !== M01_LOAD_CONTRACT_VERSION || projection.statusMapVersion !== M01_STATUS_MAP_VERSION ||
      !cutoverDate || projection.cutoverDate !== cutoverDate) {
    throw new LegacyImportApprovedSourceError("m01_version_mismatch");
  }

  if (!hasFullStatusDomain(projection.statusMap) ||
      !isTextMap(projection.yardMap) || !isTextMap(projection.branchMap) ||
      !isTextMap(projection.profileByYardMap) || !isTextMap(projection.originAuthorityMap) ||
      !(projection.excludedSignals instanceof Map) ||
      !isKeySet(projection.testYardKeys) ||
      !hasExplicitUnmappedKeys(projection.unmappedYardKeys, projection.yardMap) ||
      !hasExplicitUnmappedKeys(projection.unmappedBranchKeys, projection.branchMap)) {
    throw new LegacyImportApprovedSourceError("m01_maps_incomplete");
  }
  return projection;
}

function hasFullStatusDomain(map: LegacyImportApprovedM01Projection["statusMap"]): boolean {
  const size = LEGACY_DICTIONARY_EXPECTED_COUNTS.status_veiculos;
  if (!(map instanceof Map) || map.size !== size) return false;
  for (let number = 1; number <= size; number++) {
    const key = String(number);
    const status = map.get(key);
    if (!status || status.code !== key || status.modeA !== M01_MODE_A_STATUS_CODES.includes(key) ||
        !statusClasses.includes(status.classWithExit) || !statusClasses.includes(status.classWithoutExit) ||
        typeof status.physicalPresence !== "string" ||
        (status.holdReason !== null && !Object.hasOwn(M01_HOLD_REASONS, status.holdReason))) return false;
  }
  return true;
}

const statusClasses: readonly M01StatusClass[] = ["trabalho", "historico", "espera"];

function isTextMap(map: ReadonlyMap<string, string>): boolean {
  return map instanceof Map && [...map].every(([key, value]) => isKey(key) && hasText(value));
}

function isKeySet(set: ReadonlySet<string>): boolean {
  return set instanceof Set && [...set].every(isKey);
}

function hasExplicitUnmappedKeys(keys: ReadonlySet<string>, map: ReadonlyMap<string, string>): boolean {
  return isKeySet(keys) && [...keys].every((key) => !map.has(key));
}

function isKey(value: unknown): boolean {
  return hasText(value) && value.trim() === value;
}

function hasText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
