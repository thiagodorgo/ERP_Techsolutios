import type { LegacyImportApprovedSource } from "../legacy-import/legacy-import-approved-source.port.js";
import {
  LegacyImportApprovedSourceError,
  legacyImportBatchIdentityMismatch,
  readLegacyImportSourceApproval,
  requireApprovedM01Projection,
} from "../legacy-import/legacy-import-approved-source.js";
import type { LegacyImportRepository } from "../legacy-import/legacy-import.types.js";
import type { LegacyArchiveInclusionContextReader } from "./legacy-archive-promotion.repository.js";
import { LegacyArchiveError } from "./legacy-archive.service.js";

export function createApprovedLegacyArchiveInclusionContext(
  source: LegacyImportApprovedSource,
  findBatch: LegacyImportRepository["findBatch"],
  readCutoverDate: () => string | undefined,
): LegacyArchiveInclusionContextReader {
  return {
    async load(tenantId, record) {
      try {
        if (record.tenant_id !== tenantId || !record.import_batch_id) {
          throw new LegacyImportApprovedSourceError("source_mismatch");
        }
        const approval = await readLegacyImportSourceApproval(source, tenantId);
        const batch = await findBatch(tenantId, record.import_batch_id);
        if (!batch) throw new LegacyImportApprovedSourceError("source_unavailable");
        if (batch.tenant_id !== tenantId || batch.id !== record.import_batch_id ||
            record.source_system !== approval.sourceSystem || batch.dry_run || batch.state !== "done" ||
            legacyImportBatchIdentityMismatch(batch, { ...approval, targetYardLegacyId: batch.target_yard_legacy_id })) {
          throw new LegacyImportApprovedSourceError("source_mismatch");
        }

        const projection = requireApprovedM01Projection(approval.m01Projection, readCutoverDate());
        const { statusMap, yardMap, branchMap, testYardKeys, cutoverDate } = projection;
        const payload = record.payload;
        if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
            !hasReviewedKey(payload.ve_patio, yardMap, projection.unmappedYardKeys, testYardKeys) ||
            !hasReviewedKey(payload.ve_empresa, branchMap, projection.unmappedBranchKeys)) {
          throw new LegacyImportApprovedSourceError("m01_maps_incomplete");
        }
        return {
          decisionContext: { statusMap, yardMap, branchMap, testYardKeys, ceiling: cutoverDate },
          projectionContext: projection,
        };
      } catch (error) {
        const reason = error instanceof LegacyImportApprovedSourceError ? error.reason : "source_unavailable";
        throw new LegacyArchiveError(503, "LEGACY_ARCHIVE_UNAVAILABLE", `inclusion_${reason}`, "Inclusão temporariamente indisponível.");
      }
    },
  };
}

function hasReviewedKey(
  value: unknown,
  mapped: ReadonlyMap<string, string>,
  unmapped: ReadonlySet<string>,
  testYards?: ReadonlySet<string>,
): boolean {
  const key = value == null ? "" : String(value).trim();
  return key === "" || mapped.has(key) || unmapped.has(key) || testYards?.has(key) === true;
}
