import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type { LegacyReconciliationRepository } from "./reconciliation.repository.js";
import type { LegacyReconciliationReport } from "./reconciliation.types.js";

const DIMENSIONS = ["counts", "money", "fiscal", "media", "parity"] as const;

export class PrismaLegacyReconciliationRepository implements LegacyReconciliationRepository {
  constructor(private readonly client: PrismaClient) {}

  save(tenantId: string, actorUserId: string | null, report: LegacyReconciliationReport): Promise<void> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM legacy_import_batches WHERE tenant_id = ${tenantId}::uuid AND id = ${report.batchId}::uuid FOR UPDATE`);
      const batch = await tx.legacyImportBatch.findFirst({
        where: { tenant_id: tenantId, id: report.batchId },
        select: { id: true },
      });
      if (!batch) throw new Error("legacy_import_batch_not_found");
      const incompatible = await tx.legacyReconciliationResult.findFirst({
        where: { tenant_id: tenantId, import_batch_id: report.batchId, report_version: { not: report.version } },
        select: { id: true },
      });
      if (incompatible) throw new Error("reconciliation_version_mismatch");
      const dimensions = report.version === "legacy_reconciliation@2" ? [...DIMENSIONS, "geography" as const] : DIMENSIONS;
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
    });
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
