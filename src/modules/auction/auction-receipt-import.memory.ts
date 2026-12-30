import { randomUUID } from "node:crypto";
import { canAccessScopedResource, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { getMemoryImpoundRepositoryForTests } from "../impound/impound.service.js";
import { createMemoryNotificationService, getMemoryNotificationRepositoryForTests } from "../impound/impound.notifications.service.js";
import { AuctionError, type AuctionActorContext } from "./auction.types.js";
import { applyReceiptLine, receiptAr, receiptPlate, waitingReceipt, type ReceiptBatch, type ReceiptCandidate, type ReceiptImportRepository, type ReceiptInput } from "./auction-receipt-import.service.js";

export class MemoryReceiptImportRepository implements ReceiptImportRepository {
  private readonly batches = new Map<string, { tenantId: string; actorId: string; fingerprint: string; batch: ReceiptBatch }>();
  private queue: Promise<unknown> = Promise.resolve();
  async submit(actor: AuctionActorContext, action: string, fingerprint: string, rows: readonly ReceiptInput[], scope: EffectiveUserAccessScope): Promise<ReceiptBatch> {
    const run = async () => {
      const key = JSON.stringify([actor.tenantId, action]);
      let saved = this.batches.get(key);
      if (saved && (saved.actorId !== actor.userId || saved.fingerprint !== fingerprint)) throw new AuctionError(409, "AUCTION_CONFLICT", "receipt_action_conflict", "Este envio já foi usado para outro conteúdo.");
      if (!saved) {
        saved = { tenantId: actor.tenantId, actorId: actor.userId, fingerprint, batch: { id: randomUUID(), clientActionId: action, createdAt: new Date().toISOString(), rows: rows.map((row, index) => waitingReceipt(row, index + 1, "receipt_not_matched")) } };
        this.batches.set(key, saved);
      }
      const result = [...saved.batch.rows];
      for (let index = 0; index < result.length; index++) {
        if (result[index].status !== "WAITING") continue;
        const row = result[index];
        try {
          result[index] = await applyReceiptLine(row, index + 1, () => this.find(actor, row, scope), async (candidate, date, dispatchResult) => {
            await createMemoryNotificationService().dispatchService!.recordReturn(actor, candidate.processId, candidate.notificationId, candidate.id, { returned_at: date.toISOString(), result: dispatchResult, note: row.note || undefined });
          });
          saved.batch = { ...saved.batch, rows: [...result] };
        } catch {
          // As linhas anteriores já estão confirmadas e os recibos estão gravados; a resposta expõe a interrupção.
          return { ...saved.batch, interrupted: true };
        }
      }
      return this.project(actor, saved.batch, scope);
    };
    const work = this.queue.then(run, run); this.queue = work.catch(() => undefined); return work;
  }
  private async find(actor: AuctionActorContext, row: ReceiptInput, scope: EffectiveUserAccessScope): Promise<readonly ReceiptCandidate[]> {
    const impound = getMemoryImpoundRepositoryForTests(), notices = getMemoryNotificationRepositoryForTests();
    const candidates: ReceiptCandidate[] = [];
    for (const item of await impound.listScopedProcesses(actor.tenantId)) {
      if (!canAccessScopedResource(scope, { yardId: item.yardId, authorityId: item.profileId })) continue;
      const process = await impound.findProcessById(actor.tenantId, item.id);
      if (receiptPlate(process?.vehiclePlate ?? "") !== row.plate) continue;
      for (const notification of await notices.listNotifications({ tenantId: actor.tenantId, processId: item.id })) {
        if (notification.kind !== "OWNER_INITIAL") continue;
        const dispatches = await createMemoryNotificationService().dispatchService!.list(actor, item.id, notification.id);
        for (const dispatch of dispatches) if (!dispatch.voidedAt && ["POSTAL", "SNE"].includes(dispatch.channel) && receiptAr(dispatch.arNumber ?? "") === row.arNumber) candidates.push({ id: dispatch.id, processId: item.id, notificationId: notification.id, sentAt: dispatch.sentAt, returnedAt: dispatch.returnedAt, result: dispatch.result, note: dispatch.resultNote });
      }
    }
    return candidates;
  }
  private async project(actor: AuctionActorContext, batch: ReceiptBatch, scope: EffectiveUserAccessScope): Promise<ReceiptBatch> {
    const rows = await Promise.all(batch.rows.map(async (row) => {
      if (!row.processId) return row;
      const process = await getMemoryImpoundRepositoryForTests().findProcessById(actor.tenantId, row.processId);
      return process && canAccessScopedResource(scope, { yardId: process.yardId, authorityId: process.profileId }) ? row : waitingReceipt(row, row.line, "receipt_not_matched");
    }));
    return { ...batch, rows };
  }
  async get(actor: AuctionActorContext, id: string, scope: EffectiveUserAccessScope) {
    const found = [...this.batches.values()].find((saved) => saved.tenantId === actor.tenantId && saved.actorId === actor.userId && saved.batch.id === id);
    return found ? this.project(actor, found.batch, scope) : undefined;
  }
  async list(actor: AuctionActorContext) {
    return [...this.batches.values()].filter((saved) => saved.tenantId === actor.tenantId && saved.actorId === actor.userId).slice(-20).reverse().map(({ batch }) => ({ id: batch.id, createdAt: batch.createdAt, waiting: batch.rows.filter((row) => row.status === "WAITING").length }));
  }
}
