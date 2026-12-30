import type { Prisma } from "@prisma/client";
import { PrismaAccountReader } from "../financial-entries/financial-entry-prisma.repository.js";
import type { AuctionAccountingReceipt, AuctionAccountingStore } from "./auction-accounting.types.js";

export class PrismaAuctionAccountingStore implements AuctionAccountingStore {
  constructor(private readonly tx: Prisma.TransactionClient) {}
  async findByAction(tenantId: string, actionId: string) {
    const rows = await this.tx.$queryRaw<Array<{ snapshot: AuctionAccountingReceipt }>>`SELECT snapshot FROM auction_accounting_receipts WHERE tenant_id=${tenantId}::uuid AND client_action_id=${actionId}::uuid`;
    return rows[0]?.snapshot;
  }
  async findByReference(tenantId: string, processId: string, saleId: string, reference: string) {
    const rows = await this.tx.$queryRaw<Array<{ snapshot: AuctionAccountingReceipt }>>`SELECT snapshot FROM auction_accounting_receipts WHERE tenant_id=${tenantId}::uuid AND process_id=${processId}::uuid AND sale_id=${saleId}::uuid AND statement_reference=${reference}`;
    return rows[0]?.snapshot;
  }
  async list(tenantId: string, processId: string) {
    const rows = await this.tx.$queryRaw<Array<{ snapshot: AuctionAccountingReceipt }>>`SELECT snapshot FROM auction_accounting_receipts WHERE tenant_id=${tenantId}::uuid AND process_id=${processId}::uuid ORDER BY recorded_at DESC,id DESC`;
    return rows.map((row) => row.snapshot);
  }
  async findSale(tenantId: string, processId: string) {
    const rows = await this.tx.$queryRaw<Array<{ id: string; conduct: string; pickup_proven: boolean }>>`
      SELECT s.id,COALESCE((SELECT e.conduct FROM auction_edicts e
        WHERE e.tenant_id=s.tenant_id AND e.process_id=s.process_id AND e.round_number=s.round_number),'INTERNAL') AS conduct,
        EXISTS (SELECT 1 FROM auction_pickups k JOIN auction_pickup_authorizations a
          ON a.tenant_id=k.tenant_id AND a.process_id=k.process_id AND a.id=k.authorization_id
          WHERE k.tenant_id=s.tenant_id AND k.process_id=s.process_id AND a.sold_round=s.round_number) AS pickup_proven
      FROM auction_attempts s
      WHERE s.tenant_id=${tenantId}::uuid AND s.process_id=${processId}::uuid AND s.outcome='SOLD'
        AND NOT EXISTS (SELECT 1 FROM auction_attempts n WHERE n.tenant_id=s.tenant_id AND n.process_id=s.process_id
          AND n.outcome='NO_PAYMENT' AND n.defaulted_sale_round=s.round_number)
      ORDER BY s.round_number DESC LIMIT 1`;
    return rows[0] && { id: rows[0].id, conduct: rows[0].conduct, pickupProven: rows[0].pickup_proven };
  }
  findAccount(tenantId: string, accountId: string) { return new PrismaAccountReader(this.tx).findAccount(tenantId, accountId); }
  async insert(receipt: AuctionAccountingReceipt) {
    await this.tx.$executeRaw`
      INSERT INTO auction_accounting_receipts
        (id,tenant_id,process_id,sale_id,client_action_id,statement_reference,recorded_by,recorded_at,received_cents,debt_before_cents,remaining_debt_cents,account_id,title_id,entry_id,snapshot)
      VALUES (${receipt.id}::uuid,${receipt.tenantId}::uuid,${receipt.processId}::uuid,${receipt.saleId}::uuid,${receipt.clientActionId}::uuid,
        ${receipt.statementReference},${receipt.actorId}::uuid,${new Date(receipt.recordedAt)},${receipt.receivedCents}::bigint,
        ${receipt.debtBeforeCents}::bigint,${receipt.remainingDebtCents}::bigint,${receipt.accountId}::uuid,${receipt.titleId}::uuid,${receipt.entryId}::uuid,${JSON.stringify(receipt)}::jsonb)`;
  }
}
