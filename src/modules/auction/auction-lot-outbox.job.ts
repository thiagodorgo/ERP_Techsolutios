import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { getDefaultJobQueue, type JobQueue } from "../../infra/jobs/job.queue.js";
import type { JobHandler } from "../../infra/jobs/job.registry.js";
import type { JobEnvelope } from "../../infra/jobs/job.types.js";
import { createLogger } from "../../infra/logging/logger.js";
import { buildLotMail, createAuctionLotMailerFromEnv, DisabledAuctionLotMailer, type AuctionLotMailer } from "./auction-lot-mailer.js";
import { handOverToAuctioneer, type AuctionLotHandOver } from "./auction-lot-handover.js";

export const AUCTION_LOT_OUTBOX_JOB = "auction.lot-dispatch.consume-outbox";
export const AUCTION_LOT_OUTBOX_LEASE_MS = 5 * 60_000;
export const AUCTION_LOT_OUTBOX_MAX_ATTEMPTS = 3;
const SCAN_INTERVAL_MS = 60_000;
const SCHEDULE_RETRY_MS = 5_000;
const BATCH_SIZE = 10;
const RETRY_DELAY_MS = 60_000;
const PREPARE_EVENT = "auction.lot_dispatch.created";
const WITHDRAWAL_EVENT = "auction.lot_dispatch.manual_withdrawal_notice_requested";
const RESTRICTION_EVENT = "auction.lot_dispatch.restriction_notice_requested";
const NOTICE_REVIEW = "lot_notice_requires_review";
const SEND_EVENT = "auction.lot_dispatch.send_requested";
export const SEND_PROVIDER_STARTED = "lot_send_provider_started";
const SEND_REQUIRES_REVIEW = "lot_send_requires_review";
const logger = createLogger();

export type AuctionLotOutboxEntry = {
  id: string;
  tenantId: string;
  dispatchId: string;
  attemptId: string | null;
  eventType: typeof PREPARE_EVENT | typeof SEND_EVENT | typeof WITHDRAWAL_EVENT | typeof RESTRICTION_EVENT;
  noticeTitle?: string;
  noticeMessage?: string;
  sender?: string;
  recipient?: string;
  createdAt: Date;
  nextAttemptAt: Date | null;
  attempts: number;
};

export type AuctionLotOutboxClaim = AuctionLotOutboxEntry & { leaseUntil: Date };
export type AuctionLotOutboxOutcome =
  | { status: "COMPLETED" }
  | { status: "PASSAGE_PENDING" }
  | { status: "FAILED"; errorCode: string };

export type AuctionLotOutboxProgress = {
  status: "PENDING" | "COMPLETED" | "FAILED";
  attempts: number;
  nextAttemptAt: Date | null;
  processedAt: Date | null;
  lastErrorCode: string | null;
};

export interface AuctionLotOutboxRepository {
  claim(tenantId: string, now: Date, sendEnabled: boolean, noticesEnabled?: boolean): Promise<AuctionLotOutboxClaim | undefined>;
  renew(claim: AuctionLotOutboxClaim, now: Date, leaseUntil: Date): Promise<boolean>;
  readOutcome(claim: AuctionLotOutboxClaim): Promise<AuctionLotOutboxOutcome | undefined>;
  resumePassage?: AuctionLotHandOver;
  deliverNotice?(claim: AuctionLotOutboxClaim, mailer: AuctionLotMailer, now: () => Date): Promise<void>;
  finish(claim: AuctionLotOutboxClaim, finishedAt: Date): Promise<void>;
}

export function isAuctionLotOutboxDue(entry: Pick<AuctionLotOutboxEntry, "nextAttemptAt" | "createdAt">, now: Date): boolean {
  return (entry.nextAttemptAt ?? entry.createdAt) <= now;
}

export class PrismaAuctionLotOutboxRepository implements AuctionLotOutboxRepository {
  constructor(private readonly client: PrismaClient) {}

  readonly resumePassage: AuctionLotHandOver = (input) => handOverToAuctioneer(this.client, input);

  async claim(tenantId: string, now: Date, sendEnabled: boolean, noticesEnabled = false): Promise<AuctionLotOutboxClaim | undefined> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const [entry] = await tx.$queryRaw<AuctionLotOutboxEntry[]>`
        SELECT id::text AS id, tenant_id::text AS "tenantId", dispatch_id::text AS "dispatchId",
               payload->>'attempt_id' AS "attemptId", event_type AS "eventType",
               created_at AS "createdAt", next_attempt_at AS "nextAttemptAt", attempts,
               payload->>'title' AS "noticeTitle", payload->>'message' AS "noticeMessage",
               (SELECT d.recipient_email FROM auction_lot_dispatches d
                 WHERE d.tenant_id=o.tenant_id AND d.id=o.dispatch_id) AS recipient,
               (SELECT a.sender_email FROM auction_lot_dispatch_attempts a
                 WHERE a.tenant_id=o.tenant_id AND a.dispatch_id=o.dispatch_id AND a.status='SENT'
                 ORDER BY a.attempt_no DESC LIMIT 1) AS sender
          FROM auction_lot_dispatch_outboxes o
         WHERE tenant_id=${tenantId}::uuid AND status='PENDING' AND processed_at IS NULL
           AND attempts < ${AUCTION_LOT_OUTBOX_MAX_ATTEMPTS}
           AND COALESCE(next_attempt_at, created_at) <= ${now}::timestamptz
           AND ((${noticesEnabled} AND event_type IN (${WITHDRAWAL_EVENT}, ${RESTRICTION_EVENT}))
             OR event_type=${PREPARE_EVENT} OR (event_type=${SEND_EVENT} AND (
             ${sendEnabled} OR EXISTS (
               SELECT 1 FROM auction_lot_dispatch_attempts a
                WHERE a.tenant_id=o.tenant_id AND a.dispatch_id=o.dispatch_id
                  AND a.id::text=o.payload->>'attempt_id' AND a.status='SENT'
             )
           )))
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

  async reserveDelivery(tenantId: string, outboxId: string, dispatchId: string, attemptId: string): Promise<boolean> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const [dispatch] = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM auction_lot_dispatches
         WHERE tenant_id=${tenantId}::uuid AND id=${dispatchId}::uuid AND status='SENDING'
         FOR NO KEY UPDATE
      `;
      if (!dispatch) return false;
      const changed = await tx.$executeRaw`
        UPDATE auction_lot_dispatch_attempts a SET error_code=${SEND_PROVIDER_STARTED}
         WHERE a.tenant_id=${tenantId}::uuid AND a.dispatch_id=${dispatchId}::uuid AND a.id=${attemptId}::uuid
           AND a.status='PENDING' AND a.error_code IS NULL
           AND EXISTS (SELECT 1 FROM auction_lot_dispatch_outboxes o
             WHERE o.tenant_id=a.tenant_id AND o.dispatch_id=a.dispatch_id AND o.id=${outboxId}::uuid
               AND o.event_type=${SEND_EVENT} AND o.payload->>'attempt_id'=a.id::text AND o.status='PENDING')
      `;
      return changed === 1;
    });
  }

  async readOutcome(claim: AuctionLotOutboxClaim): Promise<AuctionLotOutboxOutcome | undefined> {
    return withTenantRls(this.client, claim.tenantId, (tx) => this.readPersistedOutcome(tx, claim));
  }

  private async readPersistedOutcome(tx: Prisma.TransactionClient, claim: AuctionLotOutboxClaim): Promise<AuctionLotOutboxOutcome | undefined> {
    const [row] = await tx.$queryRaw<Array<{
      dispatchStatus: string; prepared: boolean; attemptStatus: string | null; attemptError: string | null;
      receiptMissing: boolean; passagePending: boolean;
    }>>`
      SELECT d.status AS "dispatchStatus", (d.artifact_ref IS NOT NULL) AS prepared,
             a.status AS "attemptStatus", a.error_code AS "attemptError",
             (nullif(btrim(a.message_id), '') IS NULL) AS "receiptMissing",
             (o.payload->'passage_checked' IS DISTINCT FROM 'true'::jsonb AND EXISTS (
                SELECT 1 FROM auction_lot_dispatch_items i
                 WHERE i.tenant_id=d.tenant_id AND i.dispatch_id=d.id
             )) AS "passagePending"
        FROM auction_lot_dispatches d
        LEFT JOIN auction_lot_dispatch_attempts a ON a.tenant_id=d.tenant_id AND a.dispatch_id=d.id
          AND a.id::text=${claim.attemptId}::text
        JOIN auction_lot_dispatch_outboxes o ON o.tenant_id=d.tenant_id AND o.dispatch_id=d.id
          AND o.id=${claim.id}::uuid
       WHERE d.tenant_id=${claim.tenantId}::uuid AND d.id=${claim.dispatchId}::uuid
    `;
    if (!row) return { status: "FAILED", errorCode: "lot_dispatch_unavailable" };
    if (claim.eventType === PREPARE_EVENT) {
      if (row.prepared) return { status: "COMPLETED" };
      if (row.dispatchStatus === "FAILED") return { status: "FAILED", errorCode: "lot_prepare_failed" };
    } else {
      if (row.attemptStatus === "SENT") {
        if (row.dispatchStatus === "SUPERSEDED") return { status: "FAILED", errorCode: "lot_dispatch_superseded" };
        if (row.receiptMissing) return { status: "FAILED", errorCode: "lot_send_missing_provider_receipt" };
        return { status: row.passagePending ? "PASSAGE_PENDING" : "COMPLETED" };
      }
      if (row.attemptStatus === "FAILED") return { status: "FAILED", errorCode: row.attemptError ?? "lot_send_failed" };
      if (row.attemptStatus === null) return { status: "FAILED", errorCode: "lot_send_attempt_unavailable" };
      if (row.attemptError === SEND_PROVIDER_STARTED || row.attemptError === SEND_REQUIRES_REVIEW) {
        return { status: "FAILED", errorCode: SEND_REQUIRES_REVIEW };
      }
    }
    if (row.dispatchStatus === "SUPERSEDED") return { status: "FAILED", errorCode: "lot_dispatch_superseded" };
    if (row.dispatchStatus !== (claim.eventType === PREPARE_EVENT ? "PREPARING" : "SENDING")) {
      return { status: "FAILED", errorCode: "lot_dispatch_unavailable" };
    }
    return undefined;
  }

  async deliverNotice(claim: AuctionLotOutboxClaim, mailer: AuctionLotMailer, now: () => Date): Promise<void> {
    const { tenantId, id, dispatchId, eventType, leaseUntil, sender, recipient, noticeTitle, noticeMessage } = claim;
    const key = { tenant_id: tenantId, id, dispatch_id: dispatchId, event_type: eventType };
    const started = now();
    if (leaseUntil <= started) return;
    // A reserva precisa sobreviver à queda entre o aceite externo e o checkpoint.
    const reserved = await withTenantRls(this.client, tenantId, (tx) =>
      tx.auctionLotDispatchOutbox.updateMany({
        where: { ...key, status: "PENDING", processed_at: null, next_attempt_at: leaseUntil, last_error_code: null },
        data: {
          status: "FAILED", processed_at: started, next_attempt_at: null, attempts: claim.attempts + 1,
          last_error_code: NOTICE_REVIEW,
        },
      }));
    if (!reserved.count || !sender || !recipient || !noticeTitle || !noticeMessage) return;
    try {
      const result = await mailer.send(buildLotMail({
        from: sender, to: recipient, cc: [], subject: noticeTitle, text: noticeMessage,
      }));
      if (!result.messageId?.trim()) return;
      await withTenantRls(this.client, tenantId, (tx) =>
        tx.auctionLotDispatchOutbox.updateMany({
          where: { ...key, status: "FAILED", last_error_code: NOTICE_REVIEW, next_attempt_at: null },
          data: { status: "COMPLETED", processed_at: now(), last_error_code: null, next_attempt_at: null },
        }));
    } catch {
      logger.warn({ outboxId: id }, "Aviso de lote sem confirmação do provedor.");
    }
  }

  async finish(claim: AuctionLotOutboxClaim, finishedAt: Date): Promise<void> {
    const needsReview = await withTenantRls(this.client, claim.tenantId, async (tx) => {
      // Mesma ordem do handler: reserva o despacho antes de atualizar a tentativa e a outbox.
      await tx.$queryRaw`
        SELECT id FROM auction_lot_dispatches
         WHERE tenant_id=${claim.tenantId}::uuid AND id=${claim.dispatchId}::uuid FOR NO KEY UPDATE
      `;
      const [reserved] = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM auction_lot_dispatch_outboxes
         WHERE tenant_id=${claim.tenantId}::uuid AND id=${claim.id}::uuid AND status='PENDING'
           AND next_attempt_at=${claim.leaseUntil}::timestamptz AND processed_at IS NULL
         FOR UPDATE
      `;
      if (!reserved) return false;
      const outcome = await this.readPersistedOutcome(tx, claim);
      const progress = getAuctionLotOutboxProgress(claim, finishedAt, outcome);
      const needsReview = progress.lastErrorCode === SEND_REQUIRES_REVIEW;
      if (needsReview) {
        // O destinatário ainda pode usar os links se o provedor tiver aceitado o envio.
        const { count } = await tx.auctionLotDispatchAttempt.updateMany({
          where: { tenant_id: claim.tenantId, dispatch_id: claim.dispatchId, id: claim.attemptId!, status: "PENDING" },
          data: { error_code: SEND_REQUIRES_REVIEW },
        });
        if (count !== 1) throw new Error("lot_send_attempt_changed");
      } else if (!outcome && progress.status === "FAILED") {
        await this.failBeforeCompletion(tx, claim, finishedAt, progress.lastErrorCode!);
      }
      await tx.auctionLotDispatchOutbox.update({
        where: { tenant_id_id: { tenant_id: claim.tenantId, id: claim.id } },
        data: {
          status: progress.status, attempts: progress.attempts,
          next_attempt_at: progress.nextAttemptAt, processed_at: progress.processedAt,
          last_error_code: progress.lastErrorCode,
        },
      });
      return needsReview;
    });
    if (needsReview) logger.warn({ outboxId: claim.id, dispatchId: claim.dispatchId }, "Conferir entrega com o provedor antes de liberar o reenvio do lote.");
  }

  private async failBeforeCompletion(
    tx: Prisma.TransactionClient, claim: AuctionLotOutboxClaim, finishedAt: Date, reason: string,
  ): Promise<void> {
    const preparing = claim.eventType === PREPARE_EVENT;
    const { count } = await tx.auctionLotDispatch.updateMany({
      where: { tenant_id: claim.tenantId, id: claim.dispatchId, status: preparing ? "PREPARING" : "SENDING" },
      data: { status: "FAILED" },
    });
    if (count !== 1) throw new Error("lot_dispatch_state_changed");
    if (preparing) {
      await tx.$executeRaw`
        UPDATE auction_lot_dispatch_outboxes
           SET payload=coalesce(payload,'{}'::jsonb) || jsonb_build_object('prepare_error',${reason}::text,'prepare_attempts',${claim.attempts + 1}::int)
         WHERE tenant_id=${claim.tenantId}::uuid AND id=${claim.id}::uuid
      `;
      return;
    }
    const attempt = { tenant_id: claim.tenantId, dispatch_id: claim.dispatchId, id: claim.attemptId! };
    const { count: changed } = await tx.auctionLotDispatchAttempt.updateMany({
      where: { ...attempt, status: "PENDING", error_code: null },
      data: { status: "FAILED", error_code: reason, completed_at: finishedAt },
    });
    if (changed !== 1) throw new Error("lot_send_attempt_changed");
    await tx.auctionLotDispatchToken.updateMany({
      where: { tenant_id: attempt.tenant_id, dispatch_id: attempt.dispatch_id, attempt_id: attempt.id, revoked_at: null },
      data: { revoked_at: finishedAt },
    });
    await tx.$executeRaw`
      UPDATE auction_lot_dispatch_outboxes SET payload=payload-'protected_links'
       WHERE tenant_id=${claim.tenantId}::uuid AND id=${claim.id}::uuid
    `;
  }
}

export function getAuctionLotOutboxProgress(
  claim: AuctionLotOutboxClaim, finishedAt: Date, outcome?: AuctionLotOutboxOutcome,
): AuctionLotOutboxProgress {
  if (outcome?.status === "PASSAGE_PENDING") {
    return {
      status: "PENDING",
      attempts: claim.attempts,
      nextAttemptAt: new Date(finishedAt.getTime() + RETRY_DELAY_MS),
      processedAt: null,
      lastErrorCode: "lot_handover_pending",
    };
  }
  const errorCode = claim.eventType === PREPARE_EVENT ? "lot_prepare_failed" : "lot_send_failed";
  const attempts = claim.attempts + 1;
  const terminal = outcome !== undefined || attempts >= AUCTION_LOT_OUTBOX_MAX_ATTEMPTS;
  return {
    status: outcome?.status ?? (terminal ? "FAILED" : "PENDING"),
    attempts,
    nextAttemptAt: terminal ? null : new Date(finishedAt.getTime() + RETRY_DELAY_MS * 2 ** (attempts - 1)),
    processedAt: terminal ? finishedAt : null,
    lastErrorCode: outcome?.status === "COMPLETED" ? null : outcome?.errorCode ?? errorCode,
  };
}

type ConsumerPorts = {
  readonly repository: AuctionLotOutboxRepository;
  readonly prepare: JobHandler;
  /** Ausente enquanto o provedor de leilão estiver desligado. */
  readonly noticeMailer?: AuctionLotMailer;
  readonly send?: JobHandler;
  readonly now?: () => Date;
};

export function createAuctionLotOutboxConsumer({ repository, prepare, send, noticeMailer, now = () => new Date() }: ConsumerPorts) {
  async function processClaim(claim: AuctionLotOutboxClaim, handler: JobHandler | undefined): Promise<void> {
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
    try {
      let outcome = await repository.readOutcome(claim);
      if (!outcome && handler) {
        const payload = preparing ? { dispatch_id: claim.dispatchId } : { attempt_id: claim.attemptId };
        const job: JobEnvelope = {
          id: claim.id, correlationId: claim.id, tenantId: claim.tenantId,
          name: preparing ? "auction.lot-dispatch.prepare" : "auction.lot-dispatch.send",
          payload, attempts: claim.attempts, maxAttempts: AUCTION_LOT_OUTBOX_MAX_ATTEMPTS,
          status: "processing", backoffMs: RETRY_DELAY_MS,
          runAfter: (claim.nextAttemptAt ?? claim.createdAt).toISOString(),
          createdAt: claim.createdAt.toISOString(), updatedAt: now().toISOString(),
        };
        await handler(payload, job);
        if (!preparing) outcome = await repository.readOutcome(claim);
      }
      if (outcome?.status === "PASSAGE_PENDING" && claim.attemptId) {
        await repository.resumePassage?.({ tenantId: claim.tenantId, dispatchId: claim.dispatchId, attemptId: claim.attemptId });
      }
    } catch {
      // O checkpoint decide pela situação persistida, inclusive quando a leitura inicial falha.
    } finally {
      clearInterval(timer);
      await renewal;
    }
    await repository.finish(claim, now());
  }

  return async (tenantId: string): Promise<void> => {
    for (let index = 0; index < BATCH_SIZE; index += 1) {
      const claim = await repository.claim(tenantId, now(), send !== undefined, !!noticeMailer && !(noticeMailer instanceof DisabledAuctionLotMailer) && !!repository.deliverNotice);
      if (!claim) return;
      if (claim.tenantId !== tenantId) return;
      if (claim.eventType === WITHDRAWAL_EVENT || claim.eventType === RESTRICTION_EVENT) {
        if (!noticeMailer || !repository.deliverNotice) return;
        await repository.deliverNotice(claim, noticeMailer, now);
        continue;
      }
      const handler = claim.eventType === PREPARE_EVENT ? prepare : send;
      await processClaim(claim, handler);
    }
  };
}

function auctionLotOutboxScanId(dueAt: number): string {
  return `${AUCTION_LOT_OUTBOX_JOB}:${Math.floor(dueAt / SCAN_INTERVAL_MS)}`;
}

async function enqueueAuctionLotOutboxScan(queue: Pick<JobQueue, "enqueue">, id: string, dueAt: number): Promise<void> {
  await queue.enqueue(AUCTION_LOT_OUTBOX_JOB, {}, { id, delayMs: Math.max(0, dueAt - Date.now()), maxAttempts: 1 });
}

export function createAuctionLotOutboxScheduler(queue: Pick<JobQueue, "enqueue">) {
  const pending = new Map<string, NodeJS.Timeout | undefined>();
  let stopped = false;

  async function enqueue(id: string, dueAt: number): Promise<void> {
    try {
      await enqueueAuctionLotOutboxScan(queue, id, dueAt);
      pending.delete(id);
    } catch (error) {
      if (!stopped) {
        const timer = setTimeout(() => {
          void enqueue(id, dueAt).catch(() => {});
        }, SCHEDULE_RETRY_MS);
        timer.unref();
        pending.set(id, timer);
      }
      throw error;
    }
  }

  return {
    async schedule(): Promise<void> {
      const dueAt = Date.now() + SCAN_INTERVAL_MS;
      const id = auctionLotOutboxScanId(dueAt);
      if (stopped || pending.has(id)) return;
      pending.set(id, undefined);
      await enqueue(id, dueAt);
    },
    stop(): void {
      stopped = true;
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    },
  };
}

export function createAuctionLotOutboxScanJobHandler(
  mailer?: AuctionLotMailer,
  scheduleNext = async () => {
    const dueAt = Date.now() + SCAN_INTERVAL_MS;
    await enqueueAuctionLotOutboxScan(getDefaultJobQueue(), auctionLotOutboxScanId(dueAt), dueAt);
  },
  scan = () => scanAuctionLotOutbox(mailer),
): JobHandler {
  return async () => {
    // A varredura atual prossegue enquanto o worker recupera o agendamento do sucessor.
    await scheduleNext().catch(() => {
      logger.warn({}, "Falha ao agendar a próxima varredura da outbox de leilão.");
    });
    await scan();
  };
}

export function createAuctionLotOutboxWorkerJobs(
  queue: Pick<JobQueue, "enqueue">,
  scan?: () => Promise<void>,
  mailer: AuctionLotMailer = createAuctionLotMailerFromEnv(),
) {
  const scheduler = createAuctionLotOutboxScheduler(queue);
  return {
    ...scheduler,
    handler: createAuctionLotOutboxScanJobHandler(mailer, scheduler.schedule, scan),
    name: AUCTION_LOT_OUTBOX_JOB as typeof AUCTION_LOT_OUTBOX_JOB,
  };
}

async function scanAuctionLotOutbox(mailer?: AuctionLotMailer): Promise<void> {
  const [{ prisma }, { createAuctionLotDispatchPrepareJobHandler, createAuctionLotDispatchSendJobHandler }] =
    await Promise.all([import("../../database/prisma.js"), import("./auction-lot-send.job.js")]);
  const tenants = await prisma.tenant.findMany({ where: { status: "active" }, select: { id: true } });
  const repository = new PrismaAuctionLotOutboxRepository(prisma);
  const consume = createAuctionLotOutboxConsumer({
    repository,
    prepare: createAuctionLotDispatchPrepareJobHandler(),
    // O runtime do leilão tem providerAvailable=false. A porta de envio só pode vir da composição autorizada.
    noticeMailer: mailer,
    send: mailer && !(mailer instanceof DisabledAuctionLotMailer)
      ? createAuctionLotDispatchSendJobHandler({
          client: prisma, mailer, reserveDelivery: repository.reserveDelivery.bind(repository), handOver: repository.resumePassage,
        })
      : undefined,
  });
  for (const tenant of tenants) {
    try {
      await consume(tenant.id);
    } catch {
      logger.warn({ tenantId: tenant.id }, "Falha na varredura da outbox de leilão.");
    }
  }
}
