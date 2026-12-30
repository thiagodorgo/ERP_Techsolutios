import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { canAccessScopedResource, resolveActorAccessScope, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { resolveCanonicalUserAccessScopes } from "../core-saas/repositories/user-access-scope.repository.js";
import { PrismaNotificationDispatchRepository } from "../impound/impound.notification-dispatch-prisma.repository.js";
import { AuctionError, type AuctionActorContext } from "./auction.types.js";
import { applyReceiptLine, waitingReceipt, type ReceiptBatch, type ReceiptCandidate, type ReceiptImportRepository, type ReceiptInput } from "./auction-receipt-import.service.js";

type Saved = { id: string; created_by: string; fingerprint: string; data: ReceiptBatch };
type Candidate = { id: string; process_id: string; notification_id: string; sent_at: Date; returned_at: Date | null; result: string | null; result_note: string | null };

export class PrismaReceiptImportRepository implements ReceiptImportRepository {
  constructor(private readonly client: PrismaClient) {}
  async submit(actor: AuctionActorContext, action: string, fingerprint: string, rows: readonly ReceiptInput[], _scope: EffectiveUserAccessScope): Promise<ReceiptBatch> {
    let batch = await withTenantRls(this.client, actor.tenantId, async (tx) => {
      const initial: ReceiptBatch = { id: randomUUID(), clientActionId: action, createdAt: new Date().toISOString(), rows: rows.map((row, index) => waitingReceipt(row, index + 1, "receipt_not_matched")) };
      await tx.$executeRaw`
        INSERT INTO auction_receipt_imports (id,tenant_id,client_action_id,fingerprint,created_by,data)
        VALUES (${initial.id}::uuid,${actor.tenantId}::uuid,${action}::uuid,${fingerprint},${actor.userId}::uuid,${JSON.stringify(initial)}::jsonb)
        ON CONFLICT (tenant_id,client_action_id) DO NOTHING
      `;
      const saved = await tx.$queryRaw<Saved[]>`SELECT id,created_by,fingerprint,data FROM auction_receipt_imports WHERE tenant_id=${actor.tenantId}::uuid AND client_action_id=${action}::uuid FOR UPDATE`;
      if (saved[0].created_by !== actor.userId || saved[0].fingerprint !== fingerprint) throw new AuctionError(409, "AUCTION_CONFLICT", "receipt_action_conflict", "Este envio já foi usado para outro conteúdo.");
      return saved[0].data;
    });
    for (let index = 0; index < batch.rows.length; index++) {
      if (batch.rows[index].status !== "WAITING") continue;
      try {
        batch = await withTenantRls(this.client, actor.tenantId, async (tx) => {
          const saved = await tx.$queryRaw<Saved[]>`SELECT id,created_by,fingerprint,data FROM auction_receipt_imports WHERE tenant_id=${actor.tenantId}::uuid AND id=${batch.id}::uuid AND created_by=${actor.userId}::uuid FOR UPDATE`;
          if (!saved[0]) throw new AuctionError(404, "AUCTION_NOT_FOUND", "receipt_import_not_found", "Processamento não encontrado.");
          const current = saved[0].data, row = current.rows[index];
          if (row.status !== "WAITING") return current;
          const scope = await this.scopeTx(tx, actor);
          const applied = await applyReceiptLine(row, index + 1, () => this.findTx(tx, actor, row, scope), async (candidate, date, result) => {
            await new PrismaNotificationDispatchRepository(tx).recordReturn(actor.tenantId, candidate.processId, candidate.notificationId, candidate.id, date, result, row.note || undefined, actor.userId);
          });
          const next: ReceiptBatch = { ...current, rows: current.rows.map((item, position) => position === index ? applied : item) };
          // O retorno e seu recibo de importação confirmam juntos. Falha aqui desfaz também a notificação.
          await tx.$executeRaw`UPDATE auction_receipt_imports SET data=${JSON.stringify(next)}::jsonb WHERE tenant_id=${actor.tenantId}::uuid AND id=${next.id}::uuid AND created_by=${actor.userId}::uuid`;
          return next;
        });
      } catch {
        // Cada linha anterior tem recibo durável; nunca responder erro como se o lote inteiro tivesse sido recusado.
        return { ...batch, interrupted: true };
      }
    }
    return (await this.get(actor, batch.id, _scope))!;
  }
  private scopeTx(tx: Prisma.TransactionClient, actor: AuctionActorContext) {
    return resolveActorAccessScope({ listByUserForTenant: (userId, tenantId) => resolveCanonicalUserAccessScopes(tx, userId, tenantId) }, actor);
  }
  private async findTx(tx: Prisma.TransactionClient, actor: AuctionActorContext, row: ReceiptInput, scope: EffectiveUserAccessScope): Promise<readonly ReceiptCandidate[]> {
    const rows = await tx.$queryRaw<Candidate[]>`
      SELECT d.id,d.process_id,d.notification_id,d.sent_at,d.returned_at,d.result,d.result_note
        FROM process_notification_dispatches d
        JOIN impound_processes p ON p.tenant_id=d.tenant_id AND p.id=d.process_id
        JOIN process_notifications n ON n.tenant_id=d.tenant_id AND n.id=d.notification_id AND n.process_id=p.id
       WHERE d.tenant_id=${actor.tenantId}::uuid AND n.kind='OWNER_INITIAL' AND d.voided_at IS NULL AND d.channel IN ('POSTAL','SNE')
         AND upper(regexp_replace(d.ar_number,'[[:space:]]','','g'))=${row.arNumber}
         AND regexp_replace(upper(p.vehicle_plate),'[^A-Z0-9]','','g')=${row.plate}
         AND (${scope.organizationWide} OR p.yard_id=ANY(${[...scope.yardIds]}::uuid[]) OR p.profile_id=ANY(${[...scope.authorityIds]}::uuid[]))
       ORDER BY d.id LIMIT 2 FOR UPDATE OF p,d
    `;
    return rows.map((item) => ({ id: item.id, processId: item.process_id, notificationId: item.notification_id, sentAt: item.sent_at, returnedAt: item.returned_at, result: item.result, note: item.result_note }));
  }
  get(actor: AuctionActorContext, id: string, _scope: EffectiveUserAccessScope): Promise<ReceiptBatch | undefined> {
    return withTenantRls(this.client, actor.tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Saved[]>`SELECT id,created_by,fingerprint,data FROM auction_receipt_imports WHERE tenant_id=${actor.tenantId}::uuid AND id=${id}::uuid AND created_by=${actor.userId}::uuid`;
      if (!rows[0]) return undefined;
      const batch = rows[0].data, scope = await this.scopeTx(tx, actor);
      const ids = batch.rows.flatMap((row) => row.processId ? [row.processId] : []);
      const processes = ids.length ? await tx.impoundProcess.findMany({ where: { tenant_id: actor.tenantId, id: { in: ids } }, select: { id: true, yard_id: true, profile_id: true } }) : [];
      return { ...batch, rows: batch.rows.map((row) => {
        if (!row.processId) return row;
        const process = processes.find((item) => item.id === row.processId);
        return process && canAccessScopedResource(scope, { yardId: process.yard_id, authorityId: process.profile_id }) ? row : waitingReceipt(row, row.line, "receipt_not_matched");
      }) };
    });
  }
  list(actor: AuctionActorContext) {
    return withTenantRls(this.client, actor.tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string; data: ReceiptBatch }>>`SELECT id,data FROM auction_receipt_imports WHERE tenant_id=${actor.tenantId}::uuid AND created_by=${actor.userId}::uuid ORDER BY created_at DESC,id DESC LIMIT 20`;
      return rows.map(({ id, data }) => ({ id, createdAt: data.createdAt, waiting: data.rows.filter((row) => row.status === "WAITING").length }));
    });
  }
}
