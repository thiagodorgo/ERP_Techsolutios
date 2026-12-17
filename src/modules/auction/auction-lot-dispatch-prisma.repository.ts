import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type {
  AuctionLotDispatchCreateInput,
  AuctionLotDispatchCreateResult,
  AuctionLotDispatchListItem,
} from "./auction-lot-dispatch.types.js";
import type { AuctionLotDispatchRepository } from "./auction-lot-dispatch.repository.js";

// B-LEG-M06-09 (F1) — implementação Prisma do repositório de dispatch.
// Todos os acessos rodam dentro de `withTenantRls` (GUC `app.current_tenant_id` setado ANTES de
// qualquer instrução), então as políticas FORCE ROW LEVEL SECURITY casam tenant e ninguém lê/grava
// fora da própria organização, mesmo sob papel NOSUPERUSER NOBYPASSRLS.
export class PrismaAuctionLotDispatchRepository implements AuctionLotDispatchRepository {
  constructor(private readonly client: PrismaClient) {}

  async findEvent(tenantId: string, eventId: string): Promise<{ id: string; branchId: string | null } | undefined> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string; branch_id: string | null }>>`
        SELECT e.id::text AS id, e.branch_id::text AS branch_id
        FROM auction_events e
        WHERE e.tenant_id = ${tenantId}::uuid AND e.id = ${eventId}::uuid
      `;
      const row = rows[0];
      return row ? { id: row.id, branchId: row.branch_id } : undefined;
    });
  }

  async findAuctioneer(tenantId: string, auctioneerId: string): Promise<{ id: string; email: string | null } | undefined> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string; email: string | null }>>`
        SELECT a.id::text AS id, a.email AS email
        FROM official_auctioneers a
        WHERE a.tenant_id = ${tenantId}::uuid AND a.id = ${auctioneerId}::uuid
      `;
      const row = rows[0];
      return row ? { id: row.id, email: row.email } : undefined;
    });
  }

  // Uma transação só: cabeçalho + itens (snapshot dos lotes ativos) + outbox atômico. O outbox
  // carrega o `idempotency_key` = `${eventId}:${auctioneerId}` (UNIQUE real na migração), então um
  // segundo dispatch para o mesmo par viola a constraint e a transação INTEIRA volta (nada é
  // gravado) — é isso que o T-01 prova (counts ficam 1/1/1 após a rejeição P2002).
  async createDispatch(input: AuctionLotDispatchCreateInput): Promise<AuctionLotDispatchCreateResult> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      const inserted = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO auction_lot_dispatches
          (tenant_id, branch_id, event_id, auctioneer_id, recipient_email, status, version, created_by, updated_by)
        VALUES
          (${input.tenantId}::uuid, ${input.branchId ?? null}::uuid, ${input.eventId}::uuid,
           ${input.auctioneerId}::uuid, ${input.recipientEmail}, 'PREPARING', 1,
           ${input.actorId}::uuid, ${input.actorId}::uuid)
        RETURNING id::text AS id
      `;
      const dispatchId = inserted[0]!.id;

      await tx.$executeRaw`
        INSERT INTO auction_lot_dispatch_items (tenant_id, dispatch_id, lot_id)
        SELECT ${input.tenantId}::uuid, ${dispatchId}::uuid, l.id
        FROM auction_lots l
        WHERE l.tenant_id = ${input.tenantId}::uuid AND l.event_id = ${input.eventId}::uuid AND l.withdrawn_at IS NULL
      `;

      await tx.$executeRaw`
        INSERT INTO auction_lot_dispatch_outboxes (tenant_id, dispatch_id, idempotency_key, event_type)
        VALUES (${input.tenantId}::uuid, ${dispatchId}::uuid, ${`${input.eventId}:${input.auctioneerId}`}, 'auction.lot_dispatch.created')
      `;

      return { id: dispatchId };
    });
  }

  async listDispatches(tenantId: string, eventId: string): Promise<readonly AuctionLotDispatchListItem[]> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<
        Array<{ id: string; event_id: string; auctioneer_id: string; recipient_email: string; status: string; item_count: number; created_at: Date; updated_at: Date }>
      >`
        SELECT d.id::text AS id,
               d.event_id::text AS event_id,
               d.auctioneer_id::text AS auctioneer_id,
               d.recipient_email AS recipient_email,
               d.status AS status,
               (SELECT count(*)::int FROM auction_lot_dispatch_items i WHERE i.dispatch_id = d.id) AS item_count,
               d.created_at AS created_at,
               d.updated_at AS updated_at
        FROM auction_lot_dispatches d
        WHERE d.tenant_id = ${tenantId}::uuid AND d.event_id = ${eventId}::uuid
        ORDER BY d.created_at DESC
      `;
      return rows.map((row) => ({
        id: row.id,
        eventId: row.event_id,
        auctioneerId: row.auctioneer_id,
        recipientEmail: row.recipient_email,
        status: row.status,
        itemCount: row.item_count,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));
    });
  }
}