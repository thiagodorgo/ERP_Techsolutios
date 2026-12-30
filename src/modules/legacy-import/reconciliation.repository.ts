import { randomUUID } from "node:crypto";
import type { LegacyReconciliationResult, Prisma } from "@prisma/client";

import {
  LEGACY_RECONCILIATION_M04_VERSION, LEGACY_RECONCILIATION_M06_VERSION, type LegacyCarriedParts, type PersistableLegacyReconciliationReport,
} from "./reconciliation.types.js";

export type LegacyBatchReconciliationRows = {
  readonly rows: readonly LegacyReconciliationResult[];
  readonly complete?: boolean;
  readonly expectedVersions?: unknown;
};

export interface LegacyReconciliationRepository {
  readBatchReports?(tenantId: string, batchId: string): Promise<LegacyBatchReconciliationRows>;
  payoutSummary?(tenantId: string, batchId: string): Promise<unknown>;
  batchIssueReport?(tenantId: string, batchId: string): Promise<{
    readonly complete: boolean;
    readonly updatedAt: Date;
    readonly summary: ReturnType<typeof import("./legacy-import-issues.service.js").summarizeLegacyBatchIssues>;
  } | undefined>;
  geographicComparisons?(tenantId: string, batchId: string, projection?: import("./importers/geographic.js").LegacyGeographyProjection): Promise<NonNullable<import("./reconciliation.types.js").LegacyReconciliationSnapshot["geography"]>>;
  carriedParts?(tenantId: string, batchId: string, parts: readonly (keyof LegacyCarriedParts)[]): Promise<LegacyCarriedParts>;
  save(tenantId: string, actorUserId: string | null, report: PersistableLegacyReconciliationReport): Promise<void>;
  list(tenantId: string, batchId: string): Promise<readonly LegacyReconciliationResult[]>;
}

const LEGACY_DIMENSIONS = ["counts", "money", "fiscal", "media", "parity"] as const;
const LEGACY_DIMENSIONS_BY_VERSION = {
  "legacy_reconciliation@1": LEGACY_DIMENSIONS,
  "legacy_reconciliation@2": [...LEGACY_DIMENSIONS, "geography"],
  [LEGACY_RECONCILIATION_M06_VERSION]: LEGACY_DIMENSIONS,
  [LEGACY_RECONCILIATION_M04_VERSION]: ["money", "parity"],
} as const;

type LegacyDimension = (typeof LEGACY_DIMENSIONS_BY_VERSION)["legacy_reconciliation@2"][number];

export function getLegacyReconciliationDimensions(version: string) {
  return Object.hasOwn(LEGACY_DIMENSIONS_BY_VERSION, version)
    ? LEGACY_DIMENSIONS_BY_VERSION[version as keyof typeof LEGACY_DIMENSIONS_BY_VERSION]
    : undefined;
}

export function requireLegacyReconciliationDimensions(version: string) {
  const dimensions = getLegacyReconciliationDimensions(version);
  if (!dimensions) throw new Error("reconciliation_version_mismatch");
  return dimensions;
}

const REMEASUREMENT = /^(.+)#medicao-([1-9]\d{0,5})$/;

/** Uma remedição é gravada ao lado da versão original do relatório, com número próprio. */
export function remeasuredVersion(version: string, measurement: number): string {
  if (!Number.isSafeInteger(measurement) || measurement < 1 || measurement > 999_999) throw new Error("reconciliation_version_mismatch");
  return `${version}#medicao-${measurement}`;
}

/** Separa a versão do relatório do número da medição; 0 é a gravação original. */
export function readMeasuredVersion(stored: string): { readonly version: string; readonly measurement: number } {
  const match = REMEASUREMENT.exec(stored);
  return match ? { version: match[1]!, measurement: Number(match[2]) } : { version: stored, measurement: 0 };
}

export function reconciliationDimensionResult(report: PersistableLegacyReconciliationReport, dimension: LegacyDimension) {
  if (report.version === LEGACY_RECONCILIATION_M04_VERSION) {
    if (dimension !== "money" && dimension !== "parity") throw new Error("reconciliation_version_mismatch");
    return { data: dimension === "money" ? report.money : report.census, blockers: [] };
  }
  return {
    data: report[dimension],
    blockers: report.blockers.filter(({ dimension: blocked }) => blocked === dimension || blocked.startsWith(`${dimension}.`)),
  } as unknown as Prisma.JsonObject;
}

export class InMemoryLegacyReconciliationRepository implements LegacyReconciliationRepository {
  private readonly batches = new Map<string, LegacyReconciliationResult[]>();

  async save(tenantId: string, actorUserId: string | null, report: PersistableLegacyReconciliationReport): Promise<void> {
    const dimensions = requireLegacyReconciliationDimensions(report.version);
    const key = JSON.stringify([tenantId, report.batchId]);
    const rows = this.batches.get(key) ?? [];
    const sameVersion = rows.filter((row) => row.report_version === report.version);
    if (sameVersion.some((row) => row.integrity_sha256 !== report.integritySha256)) {
      throw new Error("reconciliation_integrity_mismatch");
    }

    const now = new Date();
    const additions = dimensions
      .filter((dimension) => !sameVersion.some((row) => row.dimension === dimension))
      .map((dimension) => ({
        id: randomUUID(),
        tenant_id: tenantId,
        import_batch_id: report.batchId,
        report_version: report.version,
        dimension,
        status: report.status,
        result: structuredClone(reconciliationDimensionResult(report, dimension)),
        integrity_sha256: report.integritySha256,
        generated_by: actorUserId,
        created_at: now,
        updated_at: now,
      }));
    this.batches.set(key, [...rows, ...additions]);
  }

  async list(tenantId: string, batchId: string): Promise<readonly LegacyReconciliationResult[]> {
    const rows = this.batches.get(JSON.stringify([tenantId, batchId])) ?? [];
    return structuredClone(rows).sort((left, right) => left.dimension.localeCompare(right.dimension));
  }
}
