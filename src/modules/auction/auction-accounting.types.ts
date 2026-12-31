import type { FinancialAccountRef } from "../financial-entries/financial-entry.repository.js";

export type AuctionAccountingReceipt = {
  readonly id: string; readonly tenantId: string; readonly processId: string; readonly saleId: string;
  readonly clientActionId: string; readonly fingerprint: string; readonly statementReference: string;
  readonly actorId: string; readonly receivedAt: string; readonly recordedAt: string;
  readonly receivedCents: number; readonly debtBeforeCents: number; readonly remainingDebtCents: number;
  readonly currency: string; readonly accountId: string; readonly titleId: string; readonly entryId: string;
  readonly allocations: readonly { readonly chargeId: string; readonly amountCents: number }[];
  readonly note: string | null;
};
export type AuctionAccountingSale = { readonly id: string; readonly conduct: string; readonly pickupProven: boolean };
export interface AuctionAccountingStore {
  findByAction(tenantId: string, actionId: string): Promise<AuctionAccountingReceipt | undefined>;
  findByReference(tenantId: string, processId: string, saleId: string, reference: string): Promise<AuctionAccountingReceipt | undefined>;
  list(tenantId: string, processId: string): Promise<readonly AuctionAccountingReceipt[]>;
  findSale(tenantId: string, processId: string): Promise<AuctionAccountingSale | undefined>;
  findAccount(tenantId: string, accountId: string): Promise<FinancialAccountRef | undefined>;
  insert(receipt: AuctionAccountingReceipt): Promise<void>;
}
