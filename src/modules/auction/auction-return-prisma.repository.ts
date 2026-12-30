import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type { AuctionReturnRepository, ConfirmReturnInSale } from "./auction-return.repository.js";
import {
  assertCanLaunch, assertSameLaunch, returnEntryDecided, returnEntryNotFound, returnEntryPending, returnItemNotFound, returnSituation,
  type LaunchReturnInput, type ReturnEntry, type ReturnEntryStatus, type ReturnEvent, type ReturnItem, type ReviewReturnInput,
} from "./auction-return.types.js";

type EntryRow = {
  entry_id: string; entry_event_id: string; entry_item_id: string; entry_process_id: string; entry_round: number; entry_action_id: string;
  entry_amount: string; winner_name: string | null; winner_document_type: string | null; winner_document_number: string | null;
  entry_status: ReturnEntryStatus; created_by: string; created_by_name: string | null; created_at: Date;
  reviewed_by: string | null; reviewed_by_name: string | null; reviewed_at: Date | null; review_reason: string | null;
};
type ItemRow = { [K in keyof EntryRow]: EntryRow[K] | null } & {
  item_id: string; lot_id: string; process_id: string; yard_id: string | null; lot_number: string | null; plate: string | null;
  vehicle: string | null; withdrawn: boolean; lotted: boolean; round_number: number | null; round_outcome: string | null;
  sold_amount: string | null; defaulted: boolean;
};

const ENTRY_COLUMNS = Prisma.sql`
  r.id::text AS entry_id, r.event_id::text AS entry_event_id, r.dispatch_item_id::text AS entry_item_id,
  r.process_id::text AS entry_process_id, r.round_number AS entry_round, r.client_action_id::text AS entry_action_id,
  r.sale_amount::text AS entry_amount, r.winner_name, r.winner_document_type, r.winner_document_number, r.status AS entry_status,
  r.created_by::text AS created_by, r.created_at, r.reviewed_by::text AS reviewed_by, r.reviewed_at, r.review_reason,
  (SELECT u.name FROM users u WHERE u.tenant_id=r.tenant_id AND u.id=r.created_by) AS created_by_name,
  (SELECT u.name FROM users u WHERE u.tenant_id=r.tenant_id AND u.id=r.reviewed_by) AS reviewed_by_name
`;

function mapEntry(row: EntryRow): ReturnEntry {
  return {
    id: row.entry_id, eventId: row.entry_event_id, itemId: row.entry_item_id, processId: row.entry_process_id,
    roundNumber: row.entry_round, clientActionId: row.entry_action_id, saleAmount: row.entry_amount,
    winner: row.winner_name && row.winner_document_type && row.winner_document_number
      ? { name: row.winner_name, documentType: row.winner_document_type, documentNumber: row.winner_document_number } : undefined,
    status: row.entry_status, createdBy: row.created_by, createdByName: row.created_by_name, createdAt: row.created_at,
    reviewedBy: row.reviewed_by, reviewedByName: row.reviewed_by_name, reviewedAt: row.reviewed_at, reviewReason: row.review_reason,
  };
}

// Um lote aparece uma vez, pelo envio mais recente que o provedor ACEITOU. A rodada é a do leiloeiro neste leilão.
async function readItems(tx: Prisma.TransactionClient, tenantId: string, eventId: string, itemId?: string): Promise<readonly ReturnItem[]> {
  const rows = await tx.$queryRaw<ItemRow[]>`
    WITH sent AS (
      SELECT DISTINCT ON (i.lot_id) i.id, i.lot_id, i.tenant_id
        FROM auction_lot_dispatch_items i
        JOIN auction_lot_dispatches d ON d.tenant_id=i.tenant_id AND d.id=i.dispatch_id
       WHERE i.tenant_id=${tenantId}::uuid AND d.event_id=${eventId}::uuid
         AND EXISTS (SELECT 1 FROM auction_lot_dispatch_attempts t
                      WHERE t.tenant_id=d.tenant_id AND t.dispatch_id=d.id AND t.status='SENT')
       ORDER BY i.lot_id, d.created_at DESC, i.id
    )
    SELECT s.id::text AS item_id, l.id::text AS lot_id, l.process_id::text AS process_id, p.yard_id::text AS yard_id, l.lot_number,
           p.vehicle_plate AS plate, nullif(concat_ws(' ', p.vehicle_brand, p.vehicle_model), '') AS vehicle,
           l.withdrawn_at IS NOT NULL AS withdrawn,
           (p.status='LOTTED' AND e.status='LOTTED') IS TRUE AS lotted,
           e.round_number, a.outcome AS round_outcome,
           CASE WHEN a.outcome='SOLD' THEN a.sold_amount::text END AS sold_amount,
           EXISTS (SELECT 1 FROM auction_attempts n WHERE n.tenant_id=l.tenant_id AND n.process_id=l.process_id
                    AND n.outcome='NO_PAYMENT' AND n.defaulted_sale_round=e.round_number) AS defaulted,
           ${ENTRY_COLUMNS}
      FROM sent s
      JOIN auction_lots l ON l.tenant_id=s.tenant_id AND l.id=s.lot_id
      JOIN impound_processes p ON p.tenant_id=l.tenant_id AND p.id=l.process_id
      LEFT JOIN LATERAL (
        SELECT x.round_number, x.status FROM auction_edicts x
         WHERE x.tenant_id=l.tenant_id AND x.process_id=l.process_id AND x.event_id=l.event_id AND x.conduct='AUCTIONEER'
         ORDER BY x.round_number DESC LIMIT 1
      ) e ON true
      LEFT JOIN auction_attempts a ON a.tenant_id=l.tenant_id AND a.process_id=l.process_id AND a.round_number=e.round_number
      LEFT JOIN LATERAL (
        SELECT y.* FROM auction_return_entries y WHERE y.tenant_id=l.tenant_id AND y.lot_id=l.id
         ORDER BY y.created_at DESC, y.id DESC LIMIT 1
      ) r ON true
     WHERE ${itemId ?? null}::uuid IS NULL OR s.id=${itemId ?? null}::uuid
     ORDER BY nullif(regexp_replace(coalesce(l.lot_number, ''), '\\D', '', 'g'), '')::numeric NULLS LAST, p.vehicle_plate, l.id
  `;
  return rows.map((row) => {
    const entry = row.entry_id ? mapEntry(row as EntryRow) : undefined;
    const situation = returnSituation({
      withdrawn: row.withdrawn, lotted: row.lotted, roundNumber: row.round_number, roundOutcome: row.round_outcome,
      defaulted: row.defaulted, hasPending: entry?.status === "PENDING",
    });
    return {
      itemId: row.item_id, lotId: row.lot_id, processId: row.process_id, yardId: row.yard_id, lotNumber: row.lot_number,
      plate: row.plate, vehicle: row.vehicle, situation, roundNumber: row.round_number,
      soldAmount: situation === "sold" ? row.sold_amount : null, entry,
    };
  });
}

async function findEntryRow(tx: Prisma.TransactionClient, tenantId: string, filter: Prisma.Sql) {
  const [row] = await tx.$queryRaw<(EntryRow & { yard_id: string | null })[]>`
    SELECT ${ENTRY_COLUMNS}, p.yard_id::text AS yard_id
      FROM auction_return_entries r
      JOIN impound_processes p ON p.tenant_id=r.tenant_id AND p.id=r.process_id
     WHERE r.tenant_id=${tenantId}::uuid AND ${filter}
  `;
  return row;
}

// Ordem única das travas: primeiro o processo, depois o lançamento. A venda segue a mesma ordem.
function lockProcess(tx: Prisma.TransactionClient, tenantId: string, processId: string): Promise<unknown> {
  return tx.$queryRaw`SELECT id FROM impound_processes WHERE tenant_id=${tenantId}::uuid AND id=${processId}::uuid FOR UPDATE`;
}

function isUniqueViolation(error: unknown): boolean {
  const failure = error as { code?: string; meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } };
  return failure?.code === "P2002" || failure?.meta?.code === "23505" || failure?.meta?.driverAdapterError?.cause?.originalCode === "23505";
}

export class PrismaAuctionReturnRepository implements AuctionReturnRepository {
  constructor(private readonly client: PrismaClient) {}

  findEvent(tenantId: string, eventId: string): Promise<ReturnEvent | undefined> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const event = await tx.auctionEvent.findFirst({
        where: { tenant_id: tenantId, id: eventId }, select: { id: true, branch_id: true, name: true, auction_on: true, status: true },
      });
      return event ? {
        id: event.id, branchId: event.branch_id, name: event.name, status: event.status, auctionOn: event.auction_on.toISOString().slice(0, 10),
      } : undefined;
    });
  }

  listItems(tenantId: string, eventId: string): Promise<readonly ReturnItem[]> {
    return withTenantRls(this.client, tenantId, (tx) => readItems(tx, tenantId, eventId));
  }

  findEntry(tenantId: string, eventId: string, entryId: string) {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const row = await findEntryRow(tx, tenantId, Prisma.sql`r.event_id=${eventId}::uuid AND r.id=${entryId}::uuid`);
      return row ? { entry: mapEntry(row), yardId: row.yard_id } : undefined;
    });
  }

  async launch(input: LaunchReturnInput): Promise<{ entryId: string; created: boolean }> {
    try {
      return await this.launchOnce(input);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // Duplo clique: a outra chamada já gravou. A repetição devolve o mesmo lançamento; lançamento alheio é recusado.
      const saved = await this.findLaunch(input);
      if (!saved) throw returnEntryPending();
      return saved;
    }
  }

  private findLaunch(input: LaunchReturnInput) {
    return withTenantRls(this.client, input.tenantId, (tx) => this.savedLaunch(tx, input));
  }

  private async savedLaunch(tx: Prisma.TransactionClient, input: LaunchReturnInput) {
    const row = await findEntryRow(tx, input.tenantId, Prisma.sql`r.client_action_id=${input.clientActionId}::uuid`);
    if (!row) return undefined;
    assertSameLaunch(mapEntry(row), input);
    return { entryId: row.entry_id, created: false };
  }

  private launchOnce(input: LaunchReturnInput): Promise<{ entryId: string; created: boolean }> {
    const { tenantId, eventId, itemId, winner } = input;
    return withTenantRls(this.client, tenantId, async (tx) => {
      const saved = await this.savedLaunch(tx, input);
      if (saved) return saved;
      const [seen] = await readItems(tx, tenantId, eventId, itemId);
      if (!seen) throw returnItemNotFound();
      await lockProcess(tx, tenantId, seen.processId);
      // A chamada idêntica que segurava a trava pode ter acabado de gravar: repete a resposta em vez de acusar pendência.
      const repeated = await this.savedLaunch(tx, input);
      if (repeated) return repeated;
      const [item] = await readItems(tx, tenantId, eventId, itemId);
      assertCanLaunch(item, input.scope);
      const [row] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO auction_return_entries
          (tenant_id, event_id, dispatch_item_id, lot_id, process_id, round_number, client_action_id, sale_amount,
           winner_name, winner_document_type, winner_document_number, created_by)
        VALUES
          (${tenantId}::uuid, ${eventId}::uuid, ${itemId}::uuid, ${item.lotId}::uuid, ${item.processId}::uuid, ${item.roundNumber},
           ${input.clientActionId}::uuid, ${input.saleAmount}::numeric, ${winner?.name ?? null}, ${winner?.documentType ?? null},
           ${winner?.documentNumber ?? null}, ${input.actorId}::uuid)
        RETURNING id::text
      `;
      return { entryId: row!.id, created: true };
    });
  }

  sendBack(input: ReviewReturnInput & { readonly reason: string }): Promise<void> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      const row = await findEntryRow(tx, input.tenantId, Prisma.sql`r.id=${input.entryId}::uuid`);
      if (!row) throw returnEntryNotFound();
      await lockProcess(tx, input.tenantId, row.entry_process_id);
      const changed = await tx.$executeRaw`
        UPDATE auction_return_entries
           SET status='RETURNED', reviewed_by=${input.actorId}::uuid, reviewed_at=${input.occurredAt}, review_reason=${input.reason}
         WHERE tenant_id=${input.tenantId}::uuid AND id=${input.entryId}::uuid AND status='PENDING'
      `;
      if (changed !== 1) throw returnEntryDecided();
    });
  }

  confirmInSale(input: ReviewReturnInput): ConfirmReturnInSale {
    return async (tx, saleId) => {
      if (!tx) throw new Error("auction_return_transaction_required");
      const changed = await tx.$executeRaw`
        UPDATE auction_return_entries
           SET status='CONFIRMED', reviewed_by=${input.actorId}::uuid, reviewed_at=${input.occurredAt}, sale_id=${saleId}::uuid
         WHERE tenant_id=${input.tenantId}::uuid AND id=${input.entryId}::uuid AND status='PENDING'
           AND created_by <> ${input.actorId}::uuid
      `;
      if (changed !== 1) throw returnEntryDecided();
    };
  }
}
