import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import {
  readMeasuredVersion,
  reconciliationDimensionResult,
  remeasuredVersion,
  requireLegacyReconciliationDimensions,
  type LegacyBatchReconciliationRows,
  type LegacyReconciliationRepository,
} from "./reconciliation.repository.js";
import { readCarriedParts } from "./carried-parts.js";
import { LEGACY_RECONCILIATION_M04_VERSION, type LegacyCarriedParts, type LegacyReconciliationReport, type PersistableLegacyReconciliationReport } from "./reconciliation.types.js";
import { m04CheckpointOf } from "./importers/m04.import.js";
import type { LegacyGeographyProjection } from "./importers/geographic.js";
import { compareLegacyGeographicProjection, type PersistedGeographicState } from "./importers/geographic.import.js";
import { readLegacyBatchIssueSummary } from "./legacy-import-issues.service.js";
import { readM08Checkpoint } from "./legacy-import.types.js";

/**
 * B-LEG-M05-08b — único corpo que persiste resultados de reconciliação (extraído do save para ser chamado dentro
 * de uma transação já aberta, E15/A15.1). O save existente delega a este gravador. `measurement` só é informado
 * pela remedição, que grava linhas novas e nunca toca nas anteriores.
 */
export async function saveLegacyReconciliationTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  actorUserId: string | null,
  report: PersistableLegacyReconciliationReport,
  replaceIncompleteM04 = false,
  measurement?: number,
): Promise<void> {
  const dimensions = requireLegacyReconciliationDimensions(report.version);
  const reportVersion = measurement === undefined ? report.version : remeasuredVersion(report.version, measurement);
  await tx.$queryRaw(Prisma.sql`SELECT id FROM legacy_import_batches WHERE tenant_id = ${tenantId}::uuid AND id = ${report.batchId}::uuid FOR UPDATE`);
  const batch = await tx.legacyImportBatch.findFirst({
    where: { tenant_id: tenantId, id: report.batchId },
    select: { id: true, state: true, checkpoint: true },
  });
  if (!batch) throw new Error("legacy_import_batch_not_found");
  if (report.version === LEGACY_RECONCILIATION_M04_VERSION &&
      (!m04CheckpointOf(batch.checkpoint) ||
        (batch.state !== "done" && (report.status !== "blocked" || !["failed", "paused"].includes(batch.state))))) {
    throw new Error("legacy_m04_reconciliation_batch_not_complete");
  }
  // @1 e @2 podem coexistir no lote, cada uma com suas dimensões. Cada gravação
  // preserva as demais versões; a releitura do lote exige que todas estejam prontas.
  const replaceBlocked = replaceIncompleteM04 && report.version === LEGACY_RECONCILIATION_M04_VERSION;
  const conflicting = await tx.legacyReconciliationResult.findFirst({
    where: {
      tenant_id: tenantId,
      import_batch_id: report.batchId,
      report_version: reportVersion,
      integrity_sha256: { not: report.integritySha256 },
    },
    select: { status: true },
  });
  const replace = conflicting?.status === "blocked" && replaceBlocked;
  if (conflicting && !replace) throw new Error("reconciliation_integrity_mismatch");

  for (const dimension of dimensions) {
    const result = {
      status: report.status,
      result: reconciliationDimensionResult(report, dimension),
      integrity_sha256: report.integritySha256,
      generated_by: actorUserId,
    };
    await tx.legacyReconciliationResult.upsert({
      where: {
        tenant_id_import_batch_id_report_version_dimension: {
          tenant_id: tenantId,
          import_batch_id: report.batchId,
          report_version: reportVersion,
          dimension,
        },
      },
      create: {
        tenant_id: tenantId,
        import_batch_id: report.batchId,
        report_version: reportVersion,
        dimension,
        ...result,
      },
      update: replace ? result : {},
    });
  }
}

/** O executor recebido já está no contexto da organização. */
export async function readReconciliationBatchTx(
  tx: Pick<Prisma.TransactionClient, "legacyImportBatch">, tenantId: string, batchId: string,
): Promise<LegacyBatchReconciliationRows> {
  const batch = await tx.legacyImportBatch.findFirst({
    where: { tenant_id: tenantId, id: batchId },
    select: { state: true, checkpoint: true, reconciliation_results: { where: { tenant_id: tenantId } } },
  });
  const checkpoint = batch?.checkpoint;
  return {
    rows: batch?.reconciliation_results ?? [],
    complete: batch?.state === "done",
    expectedVersions: checkpoint && typeof checkpoint === "object" && !Array.isArray(checkpoint)
      ? checkpoint.expectedReconciliationVersions : undefined,
  };
}

/** Remede o lote como versão nova, numerada depois da última. O chamador já segura a trava exclusiva da virada,
 * então duas remedições não recebem o mesmo número. */
export async function saveRemeasuredReconciliationTx(
  tx: Prisma.TransactionClient, tenantId: string, actorUserId: string, report: LegacyReconciliationReport,
): Promise<number> {
  const { rows } = await readReconciliationBatchTx(tx, tenantId, report.batchId);
  const measurement = 1 + Math.max(0, ...rows.map((row) => readMeasuredVersion(row.report_version).measurement));
  await saveLegacyReconciliationTx(tx, tenantId, actorUserId, report, false, measurement);
  return measurement;
}

export class PrismaLegacyReconciliationRepository implements LegacyReconciliationRepository {
  constructor(private readonly client: PrismaClient) {}

  readBatchReports(tenantId: string, batchId: string) {
    return withTenantRls(this.client, tenantId, tx => readReconciliationBatchTx(tx, tenantId, batchId), {
      isolationLevel: "RepeatableRead",
    });
  }

  batchIssueReport(tenantId: string, batchId: string) {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const batch = await tx.legacyImportBatch.findFirst({
        where: { tenant_id: tenantId, id: batchId },
        select: { checkpoint: true, state: true, updated_at: true },
      });
      if (!batch) return undefined;
      const summary = await readLegacyBatchIssueSummary(tx, tenantId, batchId, readM08Checkpoint(batch.checkpoint)?.buyerAuctionExited);
      return summary.reasons.length > 0
        ? { complete: batch.state === "done", updatedAt: batch.updated_at, summary } : undefined;
    }, { isolationLevel: "RepeatableRead" });
  }

  payoutSummary(tenantId: string, batchId: string): Promise<unknown> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const batch = await tx.legacyImportBatch.findFirst({
        where: { tenant_id: tenantId, id: batchId },
        select: { checkpoint: true },
      });
      const checkpoint = batch?.checkpoint;
      return checkpoint && typeof checkpoint === "object" && !Array.isArray(checkpoint)
        ? checkpoint.m05PayoutSummary : undefined;
    });
  }

  geographicComparisons(tenantId: string, batchId: string, projection?: LegacyGeographyProjection) {
    if (!projection) throw new Error("geographic_projection_required");
    return withTenantRls(this.client, tenantId, async (tx) => {
      const batch = await tx.legacyImportBatch.findFirst({
        where: { tenant_id: tenantId, id: batchId },
        select: { id: true, checkpoint: true },
      });
      if (!batch) throw new Error("legacy_import_batch_not_found");
      const codes = await tx.geographicCode.findMany({
        where: { OR: [{ tenant_id: null }, { tenant_id: tenantId }] },
        select: { id: true, kind: true, code: true, name: true, uf: true, version: true, is_attended: true },
      });
      const codeById = new Map(codes.map((row) => [row.id, row] as const));
      const history = await tx.historicalRecord.findMany({
        where: { tenant_id: tenantId, import_batch_id: batchId },
        select: { source_table: true, source_key: true, payload: true },
      });
      const mapRows = await tx.legacyRecordMap.findMany({
        where: { tenant_id: tenantId, import_batch_id: batchId, target_model: "GeographicCode" },
        select: { source_table: true, source_key: true, target_model: true, target_id: true },
      });
      const issueRows = await tx.legacyImportIssue.findMany({
        where: { tenant_id: tenantId, import_batch_id: batchId },
        select: { source_table: true, source_key_ref: true, issue_code: true, severity: true, reason: true },
      });
      const checkpoint = batch.checkpoint as unknown as { geographic?: { structureOnlyTables?: PersistedGeographicState["structureOnlyTables"] } } | null;
      return compareLegacyGeographicProjection(projection, {
        codes: codes.map((row) => ({ kind: row.kind, code: row.code, name: row.name, uf: row.uf, version: row.version, isAttended: row.is_attended })),
        historicalRecords: history.map((row) => ({ sourceTable: row.source_table, sourceKey: row.source_key, payload: row.payload as Record<string, unknown> })),
        // Normaliza o de-para: target_id (UUID) vira (targetKind, targetCode, isAttended) do código alvo.
        maps: mapRows.map((row) => {
          const code = codeById.get(row.target_id);
          return {
            sourceTable: row.source_table,
            sourceKey: row.source_key,
            targetModel: row.target_model,
            targetKind: code?.kind ?? null,
            targetCode: code?.code ?? null,
            isAttended: code?.is_attended ?? null,
          };
        }),
        issues: issueRows.map((row) => ({ sourceTable: row.source_table, sourceKeyRef: row.source_key_ref, issueCode: row.issue_code, severity: row.severity, reason: row.reason })),
        structureOnlyTables: checkpoint?.geographic?.structureOnlyTables ?? [],
      });
    });
  }

  carriedParts(tenantId: string, batchId: string, parts: readonly (keyof LegacyCarriedParts)[]) {
    return withTenantRls(this.client, tenantId, (tx) => readCarriedParts(tx, { tenantId, importBatchId: batchId }, parts), {
      isolationLevel: "RepeatableRead",
    });
  }

  save(tenantId: string, actorUserId: string | null, report: PersistableLegacyReconciliationReport): Promise<void> {
    return withTenantRls(this.client, tenantId, (tx) => saveLegacyReconciliationTx(tx, tenantId, actorUserId, report));
  }

  list(tenantId: string, batchId: string) {
    return withTenantRls(this.client, tenantId, (tx) => tx.legacyReconciliationResult.findMany({
      where: { tenant_id: tenantId, import_batch_id: batchId },
      orderBy: { dimension: "asc" },
    }));
  }
}
