import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { AuditLogRepository } from "../core-saas/repositories/audit-log.repository.js";
import { legacyCloseoutAuditMetadata, LegacyCloseoutHttpError } from "./closeout.service.js";
import { readMeasuredVersion } from "./reconciliation.repository.js";
import type { LegacyCloseoutRepository } from "./closeout.repository.js";
import type { LegacyCloseoutEvaluation, LegacyCloseoutReceipt } from "./closeout.types.js";
import { LegacyImportIssueError, reconcileLegacyImportCounters } from "./legacy-import-issues.service.js";

const CLOSEOUT_AUDIT_ACTION = "legacy_import.closeout_completed";
const CLOSEOUT_AUDIT_ENTITY = "LegacyImportBatch";
const REQUIRED_DIMENSIONS = ["counts", "money", "fiscal", "media", "parity"] as const;

function reconciliationDimensionBlockersEmpty(result: unknown): boolean {
  if (result === null || typeof result !== "object") return false;
  const blockers = (result as { blockers?: unknown }).blockers;
  return Array.isArray(blockers) && blockers.length === 0;
}

async function assertReconciliationReady(
  tx: Prisma.TransactionClient,
  tenantId: string,
  batchId: string,
): Promise<void> {
  const rows = await tx.legacyReconciliationResult.findMany({
    where: { tenant_id: tenantId, import_batch_id: batchId },
    select: { report_version: true, dimension: true, status: true, integrity_sha256: true, result: true },
  });
  const byVersion = new Map<string, typeof rows>();
  for (const row of rows) {
    // O fechamento da carga usa só a conciliação da carga; a remedição é da volta.
    if (readMeasuredVersion(row.report_version).measurement > 0) continue;
    const list = byVersion.get(row.report_version) ?? [];
    list.push(row);
    byVersion.set(row.report_version, list);
  }
  for (const versionRows of byVersion.values()) {
    const dims = versionRows.filter((row) => REQUIRED_DIMENSIONS.some((dimension) => dimension === row.dimension));
    if (dims.length !== REQUIRED_DIMENSIONS.length) continue;
    const hash = dims[0]!.integrity_sha256;
    const ready = dims.every((row) => row.status === "ready" && row.integrity_sha256 === hash
      && reconciliationDimensionBlockersEmpty(row.result));
    if (ready) return;
  }
  throw new LegacyCloseoutHttpError(409, "reconciliation_not_ready");
}

export class PrismaLegacyCloseoutRepository implements LegacyCloseoutRepository {
  constructor(private readonly client: PrismaClient) {}

  /** Ponto de gravação da auditoria — isolado para a prova de atomicidade da transação. */
  protected writeCloseoutAudit(
    tx: Prisma.TransactionClient,
    data: Parameters<AuditLogRepository["create"]>[0],
  ) {
    return new AuditLogRepository(tx).create(data);
  }

  closeAtomically(
    tenantId: string,
    actorUserId: string,
    evaluation: LegacyCloseoutEvaluation,
  ): Promise<LegacyCloseoutReceipt> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      // Lock do lote serializa repetições concorrentes. RLS + GUC prendem a organização.
      await tx.$queryRaw`SELECT id FROM legacy_import_batches WHERE tenant_id = ${tenantId}::uuid AND id = ${evaluation.batchId}::uuid FOR UPDATE`;
      const batch = await tx.legacyImportBatch.findFirst({
        where: { tenant_id: tenantId, id: evaluation.batchId },
        select: { state: true, rows_read: true, rows_written: true, rows_held: true, rows_skipped_structure_only: true },
      });
      if (!batch) throw new LegacyCloseoutHttpError(404, "batch_not_found");
      if (batch.state !== "done") throw new LegacyCloseoutHttpError(409, "batch_not_done");

      try {
        reconcileLegacyImportCounters({
          rowsRead: batch.rows_read,
          rowsWritten: batch.rows_written,
          rowsHeld: batch.rows_held,
          rowsSkippedStructureOnly: batch.rows_skipped_structure_only,
        });
      } catch (error) {
        // A função compartilhada da área de espera lança LegacyImportIssueError;
        // o fechamento devolve o seu próprio erro HTTP para os consumidores.
        if (error instanceof LegacyImportIssueError) {
          throw new LegacyCloseoutHttpError(error.statusCode, error.reason);
        }
        throw error;
      }

      const openIssues = await tx.legacyImportIssue.count({
        where: { tenant_id: tenantId, import_batch_id: evaluation.batchId, state: "open" },
      });
      if (openIssues > 0) throw new LegacyCloseoutHttpError(409, "legacy_import_blocking_issues_open");

      await assertReconciliationReady(tx, tenantId, evaluation.batchId);

      const existing = await tx.auditLog.findMany({
        where: { tenant_id: tenantId, action: CLOSEOUT_AUDIT_ACTION, entity: CLOSEOUT_AUDIT_ENTITY, entity_id: evaluation.batchId },
        orderBy: { created_at: "asc" },
      });
      for (const log of existing) {
        const metadata = (log.metadata ?? {}) as { evidenceSha256?: unknown; acceptedPendingCodes?: unknown };
        if (metadata.evidenceSha256 === evaluation.evidenceSha256) {
          return {
            batchId: evaluation.batchId,
            status: "closed",
            evidenceSha256: evaluation.evidenceSha256,
            closedAt: log.created_at.toISOString(),
            idempotentReplay: true,
            acceptedPendingCodes: Array.isArray(metadata.acceptedPendingCodes)
              && metadata.acceptedPendingCodes.every((code) => typeof code === "string")
              ? (metadata.acceptedPendingCodes as string[])
              : evaluation.acceptedPendingCodes,
          };
        }
        throw new LegacyCloseoutHttpError(409, "closeout_idempotency_conflict");
      }

      const created = await this.writeCloseoutAudit(tx, {
        tenant_id: tenantId,
        actor_user_id: actorUserId,
        action: CLOSEOUT_AUDIT_ACTION,
        entity: CLOSEOUT_AUDIT_ENTITY,
        entity_id: evaluation.batchId,
        metadata: legacyCloseoutAuditMetadata(evaluation) as Prisma.InputJsonValue,
      });

      return {
        batchId: evaluation.batchId,
        status: "closed",
        evidenceSha256: evaluation.evidenceSha256,
        closedAt: created.created_at.toISOString(),
        idempotentReplay: false,
        acceptedPendingCodes: evaluation.acceptedPendingCodes,
      };
    });
  }
}