import type { Prisma } from "@prisma/client";
import { AuctionError, type AuctionSaleWinner, type AuctionSaleWinnerInput } from "./auction.types.js";

export interface AuctionWinnerRepository {
  save(tx: Prisma.TransactionClient | undefined, input: AuctionSaleWinnerInput): Promise<void>;
  findForSale(tenantId: string, saleId: string, canRead: boolean, tx?: Prisma.TransactionClient): Promise<AuctionSaleWinner | undefined>;
}

function assertSame(saved: AuctionSaleWinner, incoming: AuctionSaleWinnerInput): void {
  if (saved.name !== incoming.name || saved.documentType !== incoming.documentType || saved.documentNumber !== incoming.documentNumber) {
    throw new AuctionError(409, "AUCTION_CONFLICT", "auction_winner_conflict", "A identidade do arrematante difere da já registrada. Nada foi alterado.");
  }
}

export class MemoryAuctionWinnerRepository implements AuctionWinnerRepository {
  private readonly records = new Map<string, AuctionSaleWinner>();
  async save(_tx: Prisma.TransactionClient | undefined, input: AuctionSaleWinnerInput): Promise<void> {
    const key = JSON.stringify([input.tenantId, input.saleId]);
    const saved = this.records.get(key);
    if (saved) { assertSame(saved, input); return; }
    this.records.set(key, { ...input, createdAt: new Date() });
  }
  discardNewSale(tenantId: string, saleId: string): void {
    this.records.delete(JSON.stringify([tenantId, saleId]));
  }
  async findForSale(tenantId: string, saleId: string, canRead: boolean): Promise<AuctionSaleWinner | undefined> {
    if (!canRead) return undefined;
    const record = this.records.get(JSON.stringify([tenantId, saleId]));
    return record ? { ...record } : undefined;
  }
}

type WinnerRow = { tenant_id: string; sale_id: string; name: string; document_type: string; document_number: string; recorded_by: string; created_at: Date };
function mapRow(row: WinnerRow): AuctionSaleWinner {
  return { tenantId: row.tenant_id, saleId: row.sale_id, name: row.name, documentType: row.document_type, documentNumber: row.document_number, recordedBy: row.recorded_by, createdAt: row.created_at };
}
export class PrismaAuctionWinnerRepository implements AuctionWinnerRepository {
  async save(tx: Prisma.TransactionClient | undefined, input: AuctionSaleWinnerInput): Promise<void> {
    if (!tx) throw new Error("auction_winner_transaction_required");
    let saved: AuctionSaleWinner | undefined;
    try {
      await tx.$executeRaw`INSERT INTO auction_sale_winners (tenant_id, sale_id, name, document_type, document_number, recorded_by) VALUES (${input.tenantId}::uuid, ${input.saleId}::uuid, ${input.name}, ${input.documentType}, ${input.documentNumber}, ${input.recordedBy}::uuid) ON CONFLICT (tenant_id, sale_id) DO NOTHING`;
      saved = await this.findForSale(input.tenantId, input.saleId, true, tx);
    } catch {
      throw new Error("auction_winner_save_failed");
    }
    if (!saved) throw new Error("auction_winner_save_failed");
    assertSame(saved, input);
  }
  async findForSale(tenantId: string, saleId: string, canRead: boolean, tx?: Prisma.TransactionClient): Promise<AuctionSaleWinner | undefined> {
    if (!canRead) return undefined;
    if (!tx) throw new Error("auction_winner_transaction_required");
    const rows = await tx.$queryRaw<WinnerRow[]>`SELECT tenant_id, sale_id, name, document_type, document_number, recorded_by, created_at FROM auction_sale_winners WHERE tenant_id = ${tenantId}::uuid AND sale_id = ${saleId}::uuid`;
    return rows[0] ? mapRow(rows[0]) : undefined;
  }
}
