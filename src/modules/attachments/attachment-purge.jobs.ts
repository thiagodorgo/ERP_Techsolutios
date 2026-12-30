import type { PrismaClient } from "@prisma/client";

import { env } from "../../config/env.js";
import { getWorkerHealthReport } from "../../infra/jobs/job.heartbeat.js";
import { createLogger } from "../../infra/logging/logger.js";
import { deleteStoredAttachmentFile } from "./attachment.storage.js";
import type { AttachmentPurgeRepository } from "./attachment.repository.js";
import { FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE } from "./attachment.types.js";

const JOB_NAME = "attachment.purge-pending";
const SWEEP_INTERVAL_MS = 60_000;
const PAGE_SIZE = 100;

const logger = createLogger();
let lastCompletedSweep: number | undefined;
let sweepTimer: NodeJS.Timeout | undefined;

export function isAttachmentPurgeWorkerHealthy(): boolean {
  return env.ATTACHMENT_PURGE_WORKER_ENABLED && env.JOBS_WORKER_ENABLED &&
    getWorkerHealthReport().status === "up" &&
    lastCompletedSweep !== undefined && Date.now() - lastCompletedSweep < 3 * SWEEP_INTERVAL_MS;
}

export async function sweepPendingAttachmentPurges(
  tenantId: string,
  repository: AttachmentPurgeRepository,
): Promise<void> {
  let afterId: string | undefined;
  for (;;) {
    const pending = await repository.listPendingPurges(tenantId, PAGE_SIZE, afterId);
    for (const attachment of pending) {
      if (attachment.entityType === FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE) continue;
      try {
        const provider = attachment.storageProvider === "local" || attachment.storageProvider === "s3"
          ? attachment.storageProvider : undefined;
        if (attachment.storageKey && !provider) {
          logger.warn({ job: JOB_NAME }, "Anexo pendente com armazenamento desconhecido.");
          continue;
        }
        if (!await repository.claimPendingPurge(tenantId, attachment.id, attachment.purgeRequestedAt)) continue;
        if (attachment.storageKey && provider) await deleteStoredAttachmentFile(attachment.storageKey, provider);
        await repository.finalizePurgeAfterObjectRemoval(tenantId, attachment.id, attachment.purgeRequestedAt);
      } catch {
        logger.warn({ job: JOB_NAME }, "Não foi possível concluir a exclusão do anexo. A linha continua pendente.");
      }
    }
    if (pending.length < PAGE_SIZE) return;
    afterId = pending.at(-1)?.id;
  }
}

export function startAttachmentPurgeWorker(
  prisma: PrismaClient,
  repository: AttachmentPurgeRepository,
): void {
  if (!env.ATTACHMENT_PURGE_WORKER_ENABLED || sweepTimer) return;

  // A agenda usa a marca no banco. Uma falha na fila de jobs não descarta as pendências.
  const sweep = async () => {
    try {
      const tenants = await prisma.tenant.findMany({
        where: { status: "active" },
        select: { id: true },
      });
      let completed = true;
      for (const tenant of tenants) {
        try {
          await sweepPendingAttachmentPurges(tenant.id, repository);
        } catch {
          completed = false;
          logger.warn({ job: JOB_NAME }, "Não foi possível consultar os anexos pendentes da organização.");
        }
      }
      if (completed) lastCompletedSweep = Date.now();
    } catch {
      logger.warn({ job: JOB_NAME }, "Não foi possível consultar as organizações para o expurgo.");
    } finally {
      schedule(SWEEP_INTERVAL_MS);
    }
  };
  const schedule = (delay: number) => {
    sweepTimer = setTimeout(() => { void sweep(); }, delay);
    sweepTimer.unref();
  };
  schedule(0);
}
