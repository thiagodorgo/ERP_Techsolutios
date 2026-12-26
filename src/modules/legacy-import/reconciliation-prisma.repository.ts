import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type { LegacyReconciliationRepository } from "./reconciliation.repository.js";
import { M10_PARITY_REPORT_VERSION, type LegacyReconciliationReport } from "./reconciliation.types.js";
import type { LegacyGeographyProjection } from "./importers/geographic.js";
import { compareLegacyGeographicProjection, type PersistedGeographicState } from "./importers/geographic.import.js";

const DIMENSIONS = ["counts", "money", "fiscal", "media", "parity"] as const;
const V2_DIMENSIONS = [...DIMENSIONS, "geography"] as const;

/**
 * B-LEG-M05-08b — único corpo que persiste resultados de reconciliação (extraído do save para ser chamado dentro
 * de uma transação já aberta, E15/A15.1). O save existente delega a este gravador.
 */
export async function saveLegacyReconciliationTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  actorUserId: string | null,
  report: LegacyReconciliationReport,
): Promise<void> {
  await tx.$queryRaw(Prisma.sql`SELECT id FROM legacy_import_batches WHERE tenant_id = ${tenantId}::uuid AND id = ${report.batchId}::uuid FOR UPDATE`);
  const batch = await tx.legacyImportBatch.findFirst({
    where: { tenant_id: tenantId, id: report.batchId },
    select: { id: true },
  });
  if (!batch) throw new Error("legacy_import_batch_not_found");
  const incompatible = await tx.legacyReconciliationResult.findFirst({
    where: { tenant_id: tenantId, import_batch_id: report.batchId, report_version: { notIn: [report.version, M10_PARITY_REPORT_VERSION] } },
    select: { id: true },
  });
  if (incompatible) throw new Error("reconciliation_version_mismatch");
  const dimensions = report.version === "legacy_reconciliation@2" ? V2_DIMENSIONS : DIMENSIONS;
  for (const dimension of dimensions) {
    const payload = {
      data: report[dimension],
      blockers: report.blockers.filter((blocker) => belongsToDimension(blocker.dimension, dimension)),
    } as unknown as Prisma.InputJsonValue;
    await tx.legacyReconciliationResult.upsert({
      where: {
        tenant_id_import_batch_id_report_version_dimension: {
          tenant_id: tenantId,
          import_batch_id: report.batchId,
          report_version: report.version,
          dimension,
        },
      },
      create: {
        tenant_id: tenantId,
        import_batch_id: report.batchId,
        report_version: report.version,
        dimension,
        status: report.status,
        result: payload,
        integrity_sha256: report.integritySha256,
        generated_by: actorUserId,
      },
      update: {
        status: report.status,
        result: payload,
        integrity_sha256: report.integritySha256,
        generated_by: actorUserId,
      },
    });
  }
}

export class PrismaLegacyReconciliationRepository implements LegacyReconciliationRepository {
  constructor(private readonly client: PrismaClient) {}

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

  save(tenantId: string, actorUserId: string | null, report: LegacyReconciliationReport): Promise<void> {
    return withTenantRls(this.client, tenantId, (tx) => saveLegacyReconciliationTx(tx, tenantId, actorUserId, report));
  }

  list(tenantId: string, batchId: string) {
    return withTenantRls(this.client, tenantId, (tx) => tx.legacyReconciliationResult.findMany({
      where: { tenant_id: tenantId, import_batch_id: batchId },
      orderBy: { dimension: "asc" },
    }));
  }
}

function belongsToDimension(blockerDimension: string, dimension: string): boolean {
  return blockerDimension === dimension || blockerDimension.startsWith(`${dimension}.`);
}
