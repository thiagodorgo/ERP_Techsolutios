import { Prisma, type PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import type { LotNotice, LotNoticeTx, LotNoticeUnit } from "./auction-lot-notice.service.js";

export class PrismaLotNoticeTx implements LotNoticeTx {
  constructor(private readonly tx: Prisma.TransactionClient) {}
  async event(tenantId: string, eventId: string) {
    const rows=await this.tx.$queryRaw<{branchId:string|null}[]>`SELECT branch_id::text AS "branchId" FROM auction_events WHERE tenant_id=${tenantId}::uuid AND id=${eventId}::uuid`;
    return rows[0];
  }
  private async read(tenantId: string,eventId: string,id?: string) {
    const rows=await this.tx.$queryRaw<LotNotice[]>`
      SELECT o.id::text, o.tenant_id::text AS "tenantId", d.event_id::text AS "eventId", d.id::text AS "dispatchId",
        e.branch_id::text AS "branchId", COALESCE(o.payload->>'root_notice_id',o.id::text) AS "rootId",
        ARRAY(SELECT p.yard_id::text FROM auction_lot_dispatch_items i
          JOIN auction_lots l ON l.tenant_id=i.tenant_id AND l.id=i.lot_id
          JOIN impound_processes p ON p.tenant_id=l.tenant_id AND p.id=l.process_id
          WHERE i.tenant_id=o.tenant_id AND i.dispatch_id=o.dispatch_id) AS "yardIds",
        COALESCE(o.payload->>'title','Aviso ao leiloeiro') AS title, COALESCE(o.payload->>'message','') AS message,
        o.status, o.created_at AS "createdAt", COALESCE((o.payload->>'first_requested_at')::timestamptz,o.created_at) AS "firstRequestedAt",
        o.processed_at AS "processedAt", o.event_type AS "eventType", o.payload, o.idempotency_key AS "idempotencyKey"
      FROM auction_lot_dispatch_outboxes o
      JOIN auction_lot_dispatches d ON d.tenant_id=o.tenant_id AND d.id=o.dispatch_id
      JOIN auction_events e ON e.tenant_id=d.tenant_id AND e.id=d.event_id
      WHERE o.tenant_id=${tenantId}::uuid AND d.event_id=${eventId}::uuid
        AND o.event_type IN ('auction.lot_dispatch.manual_withdrawal_notice_requested','auction.lot_dispatch.restriction_notice_requested')
        ${id ? Prisma.sql`AND o.id=${id}::uuid` : Prisma.empty}
      ORDER BY o.created_at,o.id ${id ? Prisma.sql`FOR UPDATE OF o` : Prisma.empty}
    `;
    return rows;
  }
  list(tenantId: string,eventId: string) { return this.read(tenantId,eventId); }
  async find(tenantId: string,eventId: string,id: string) { return (await this.read(tenantId,eventId,id))[0]; }
  async insert(row: LotNotice, actorId: string, reason: string) {
    await this.tx.$executeRaw`INSERT INTO auction_lot_dispatch_outboxes (id,tenant_id,dispatch_id,idempotency_key,event_type,status,payload,created_at)
      VALUES (${row.id}::uuid,${row.tenantId}::uuid,${row.dispatchId}::uuid,${row.idempotencyKey},${row.eventType},'PENDING',${JSON.stringify(row.payload)}::jsonb,${row.createdAt})`;
    await this.tx.auditLog.create({data:{tenant_id:row.tenantId,actor_user_id:actorId,action:"auction.lot_notice.retry",entity:"auction_lot_dispatch_outbox",entity_id:row.id,metadata:{previousId:typeof row.payload.retry_of === "string" ? row.payload.retry_of : null,rootId:row.rootId,reason,requestedAt:row.createdAt.toISOString()}}});
  }
}
export class PrismaLotNoticeUnit implements LotNoticeUnit {
  constructor(private readonly client: PrismaClient) {}
  run<T>(tenantId: string,work:(tx:LotNoticeTx)=>Promise<T>) { return withTenantRls(this.client,tenantId,tx=>work(new PrismaLotNoticeTx(tx))); }
}
