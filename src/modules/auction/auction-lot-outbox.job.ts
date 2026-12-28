import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { getDefaultJobQueue } from "../../infra/jobs/job.queue.js";
import type { JobHandler } from "../../infra/jobs/job.registry.js";
import type { JobEnvelope } from "../../infra/jobs/job.types.js";
import { createLogger } from "../../infra/logging/logger.js";
import { DisabledAuctionLotMailer, type AuctionLotMailer } from "./auction-lot-mailer.js";

export const AUCTION_LOT_OUTBOX_JOB = "auction.lot-dispatch.consume-outbox";
export const AUCTION_LOT_OUTBOX_LEASE_MS = 5 * 60_000;
export const AUCTION_LOT_OUTBOX_MAX_ATTEMPTS = 3;
const SCAN_INTERVAL_MS = 60_000;
const BATCH_SIZE = 10;
const RETRY_DELAY_MS = 60_000;
const PREPARE_EVENT = "auction.lot_dispatch.created";
const SEND_EVENT = "auction.lot_dispatch.send_requested";
const logger = createLogger();

export type AuctionLotOutboxEntry = {
  id: string;
  tenantId: string;
  dispatchId: string;
  attemptId: string | null;
  eventType: typeof PREPARE_EVENT | typeof SEND_EVENT;
  createdAt: Date;
  nextAttemptAt: Date | null;
  attempts: number;
};

export type AuctionLotOutboxClaim = AuctionLotOutboxEntry & { leaseUntil: Date };
export type AuctionLotOutboxOutcome =
  | { status: "COMPLETED" }
  | { status: "FAILED"; errorCode: string };

export type AuctionLotOutboxProgress = {
  status: "PENDING" | AuctionLotOutboxOutcome["status"];
  attempts: number;
  nextAttemptAt: Date | null;
  processedAt: Date | null;
  lastErrorCode: string | null;
};

export interface AuctionLotOutboxRepository {
  claim(tenantId: string, now: Date, sendEnabled: boolean): Promise<AuctionLotOutboxClaim | undefined>;
  renew(claim: AuctionLotOutboxClaim, now: Date, leaseUntil: Date): Promise<boolean>;
  readOutcome(claim: AuctionLotOutboxClaim): Promise<AuctionLotOutboxOutcome | undefined>;
  finish(claim: AuctionLotOutboxClaim, progress: AuctionLotOutboxProgress): Promise<void>;
}

export function isAuctionLotOutboxDue(entry: Pick<AuctionLotOutboxEntry, "nextAttemptAt" | "createdAt">, now: Date): boolean {
  return (entry.nextAttemptAt ?? entry.createdAt) <= now;
}

export class PrismaAuctionLotOutboxRepository implements AuctionLotOutboxRepository {
  constructor(private readonly client: PrismaClient) {}

  async claim(tenantId: string, now: Date, sendEnabled: boolean): Promise<AuctionLotOutboxClaim | undefined> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const [entry] = await tx.$queryRaw<AuctionLotOutboxEntry[]>`
        SELECT id::text AS id, tenant_id::text AS "tenantId", dispatch_id::text AS "dispatchId",
               payload->>'attempt_id' AS "attemptId", event_type AS "eventType",
               created_at AS "createdAt", next_attempt_at AS "nextAttemptAt", attempts
          FROM auction_lot_dispatch_outboxes
         WHERE tenant_id=${tenantId}::uuid AND status='PENDING' AND processed_at IS NULL
           AND attempts < ${AUCTION_LOT_OUTBOX_MAX_ATTEMPTS}
           AND COALESCE(next_attempt_at, created_at) <= ${now}::timestamptz
           AND (event_type=${PREPARE_EVENT} OR (${sendEnabled} AND event_type=${SEND_EVENT}))
         ORDER BY COALESCE(next_attempt_at, created_at), created_at, id
         LIMIT 1
         FOR UPDATE SKIP LOCKED
      `;
      if (!entry || !isAuctionLotOutboxDue(entry, now)) return undefined;
      const leaseUntil = new Date(now.getTime() + AUCTION_LOT_OUTBOX_LEASE_MS);
      await tx.auctionLotDispatchOutbox.update({
        where: { tenant_id_id: { tenant_id: tenantId, id: entry.id } },
        data: { next_attempt_at: leaseUntil },
      });
      return { ...entry, leaseUntil };
    });
  }

  async renew(claim: AuctionLotOutboxClaim, now: Date, leaseUntil: Date): Promise<boolean> {
    const { count } = await withTenantRls(this.client, claim.tenantId, (tx) =>
      tx.auctionLotDispatchOutbox.updateMany({
        where: {
          tenant_id: claim.tenantId, id: claim.id, status: "PENDING", processed_at: null,
          next_attempt_at: { equals: claim.leaseUntil, gt: now },
        },
        data: { next_attempt_at: leaseUntil },
      }));
    return count === 1;
  }

  async readOutcome(claim: AuctionLotOutboxClaim): Promise<AuctionLotOutboxOutcome | undefined> {
    return withTenantRls(this.client, claim.tenantId, async (tx) => {
      const [row] = await tx.$queryRaw<Array<{
        dispatchStatus: string; prepared: boolean; attemptStatus: string | null;
      }>>`
        SELECT d.status AS "dispatchStatus", (d.artifact_ref IS NOT NULL) AS prepared, a.status AS "attemptStatus"
          FROM auction_lot_dispatches d
          LEFT JOIN auction_lot_dispatch_attempts a ON a.tenant_id=d.tenant_id AND a.dispatch_id=d.id
            AND a.id::text=${claim.attemptId}::text
         WHERE d.tenant_id=${claim.tenantId}::uuid AND d.id=${claim.dispatchId}::uuid
      `;
      if (!row) return { status: "FAILED", errorCode: "lot_dispatch_unavailable" };
      if (claim.eventType === PREPARE_EVENT) {
        if (row.prepared) return { status: "COMPLETED" };
        if (row.dispatchStatus === "FAILED") return { status: "FAILED", errorCode: "lot_prepare_failed" };
      } else {
        if (row.attemptStatus === "SENT") return { status: "COMPLETED" };
        if (row.attemptStatus === "FAILED") return { status: "FAILED", errorCode: "lot_send_failed" };
        if (row.attemptStatus === null) return { status: "FAILED", errorCode: "lot_send_attempt_unavailable" };
      }
      if (row.dispatchStatus === "SUPERSEDED") return { status: "FAILED", errorCode: "lot_dispatch_superseded" };
      return undefined;
    });
  }

  async finish(claim: AuctionLotOutboxClaim, progress: AuctionLotOutboxProgress): Promise<void> {
    await withTenantRls(this.client, claim.tenantId, (tx) =>
      tx.auctionLotDispatchOutbox.updateMany({
        where: {
          tenant_id: claim.tenantId, id: claim.id, status: "PENDING",
          next_attempt_at: claim.leaseUntil, processed_at: null,
        },
        data: {
          status: progress.status, attempts: progress.attempts,
          next_attempt_at: progress.nextAttemptAt, processed_at: progress.processedAt,
          last_error_code: progress.lastErrorCode,
        },
      }));
  }
}

type ConsumerPorts = {
  readonly repository: AuctionLotOutboxRepository;
  readonly prepare: JobHandler;
  /** Ausente enquanto o provedor de leilão estiver desligado. */
  readonly send?: JobHandler;
  readonly now?: () => Date;
};

export function createAuctionLotOutboxConsumer({ repository, prepare, send, now = () => new Date() }: ConsumerPorts) {
  async function processClaim(claim: AuctionLotOutboxClaim, handler: JobHandler): Promise<void> {
    let renewal: Promise<void> | undefined;
    // O processo que cai para de renovar. A próxima varredura recupera a linha após o prazo e
    // consulta o resultado persistido antes de repetir o handler. A reserva vigente não consome tentativa.
    const timer = setInterval(() => {
      if (renewal) return;
      const currentTime = now();
      const leaseUntil = new Date(currentTime.getTime() + AUCTION_LOT_OUTBOX_LEASE_MS);
      renewal = repository.renew(claim, currentTime, leaseUntil)
        .then((renewed) => {
          if (renewed) claim.leaseUntil = leaseUntil;
        })
        .catch(() => { logger.warn({ outboxId: claim.id }, "Falha ao renovar a reserva da outbox de leilão."); })
        .finally(() => { renewal = undefined; });
    }, SCAN_INTERVAL_MS);
    timer.unref();

    const preparing = claim.eventType === PREPARE_EVENT;
    const errorCode = preparing ? "lot_prepare_failed" : "lot_send_failed";
    const attempts = claim.attempts + 1;
    let outcome: AuctionLotOutboxOutcome | undefined;
    try {
      outcome = await repository.readOutcome(claim);
      if (!outcome) {
        const payload = preparing ? { dispatch_id: claim.dispatchId } : { attempt_id: claim.attemptId };
        const job: JobEnvelope = {
          id: claim.id, correlationId: claim.id, tenantId: claim.tenantId,
          name: preparing ? "auction.lot-dispatch.prepare" : "auction.lot-dispatch.send",
          payload, attempts: claim.attempts, maxAttempts: AUCTION_LOT_OUTBOX_MAX_ATTEMPTS,
          status: "processing", backoffMs: RETRY_DELAY_MS,
          runAfter: (claim.nextAttemptAt ?? claim.createdAt).toISOString(),
          createdAt: claim.createdAt.toISOString(), updatedAt: now().toISOString(),
        };
        try {
          await handler(payload, job);
        } catch {
          // O handler pode ter gravado uma falha terminal antes de lançar.
        }
        outcome = await repository.readOutcome(claim);
      }
    } finally {
      clearInterval(timer);
      await renewal;
    }
    const finishedAt = now();
    if (!outcome && attempts >= AUCTION_LOT_OUTBOX_MAX_ATTEMPTS) {
      outcome = { status: "FAILED", errorCode };
    }
    await repository.finish(claim, {
      status: outcome?.status ?? "PENDING",
      attempts,
      nextAttemptAt: outcome ? null : new Date(finishedAt.getTime() + RETRY_DELAY_MS * 2 ** (attempts - 1)),
      processedAt: outcome ? finishedAt : null,
      lastErrorCode: outcome?.status === "COMPLETED" ? null : outcome?.errorCode ?? errorCode,
    });
  }

  return async (tenantId: string): Promise<void> => {
    for (let index = 0; index < BATCH_SIZE; index += 1) {
      const claim = await repository.claim(tenantId, now(), send !== undefined);
      if (!claim) return;
      const handler = claim.eventType === PREPARE_EVENT ? prepare : send;
      if (handler) await processClaim(claim, handler);
    }
  };
}

export async function enqueueInitialAuctionLotOutboxScan(delayMs = 0): Promise<void> {
  await getDefaultJobQueue().enqueue(AUCTION_LOT_OUTBOX_JOB, {}, { delayMs, maxAttempts: 1 });
}

export function createAuctionLotOutboxScanJobHandler(mailer?: AuctionLotMailer): JobHandler {
  return async () => {
    // Já deixa um sucessor no Redis antes do trabalho. Uma queda durante o tick deixa a outbox recuperável.
    await enqueueInitialAuctionLotOutboxScan(SCAN_INTERVAL_MS);
    const [{ prisma }, { createAuctionLotDispatchPrepareJobHandler, createAuctionLotDispatchSendJobHandler }] =
      await Promise.all([import("../../database/prisma.js"), import("./auction-lot-send.job.js")]);
    const tenants = await prisma.tenant.findMany({ where: { status: "active" }, select: { id: true } });
    const consume = createAuctionLotOutboxConsumer({
      repository: new PrismaAuctionLotOutboxRepository(prisma),
      prepare: createAuctionLotDispatchPrepareJobHandler(),
      // O runtime do leilão tem providerAvailable=false. A porta de envio só pode vir da composição autorizada.
      send: mailer && !(mailer instanceof DisabledAuctionLotMailer)
        ? createAuctionLotDispatchSendJobHandler({ client: prisma, mailer })
        : undefined,
    });
    for (const tenant of tenants) {
      try {
        await consume(tenant.id);
      } catch {
        logger.warn({ tenantId: tenant.id }, "Falha na varredura da outbox de leilão.");
      }
    }
  };
}
