import type { AuctionAccountingReceipt, AuctionAccountingStore } from "./auction-accounting.types.js";
import { AuctionError } from "./auction.types.js";

export class MemoryAuctionAccountingStore implements AuctionAccountingStore {
  private readonly rows: AuctionAccountingReceipt[] = [];
  async findByAction(tenantId: string, actionId: string) { return this.rows.find((row) => row.tenantId === tenantId && row.clientActionId === actionId); }
  async findByReference(tenantId: string, processId: string, saleId: string, reference: string) { return this.rows.find((row) => row.tenantId === tenantId && row.processId === processId && row.saleId === saleId && row.statementReference === reference); }
  async list(tenantId: string, processId: string) { return this.rows.filter((row) => row.tenantId === tenantId && row.processId === processId).slice().reverse(); }
  async findSale(tenantId: string, processId: string) {
    const [{ getMemoryAuctionRepositoryForTests }, { findActiveSale }] = await Promise.all([import("./auction.service.js"), import("./auction.repository.js")]);
    const state = await getMemoryAuctionRepositoryForTests().getState(tenantId, processId);
    const sale = findActiveSale(state?.attempts ?? []);
    const { provesWinnerPickupExitForSale } = await import("./auction.settlement.repository.js");
    return sale && { id: sale.id, conduct: state?.edicts.find((row) => row.roundNumber === sale.roundNumber)?.conduct ?? "INTERNAL", pickupProven: provesWinnerPickupExitForSale(sale.roundNumber, await getMemoryAuctionRepositoryForTests().getPickupState(tenantId, processId)) };
  }
  async findAccount(tenantId: string, accountId: string) {
    const { getMemoryFinancialAccountRepositoryForTests } = await import("../financial-accounts/financial-account.service.js");
    const account = await getMemoryFinancialAccountRepositoryForTests().findById(tenantId, accountId);
    return account && { id: account.id, name: account.name, currency: account.currency, isActive: account.isActive, openingBalance: account.openingBalance };
  }
  async insert(receipt: AuctionAccountingReceipt): Promise<void> {
    if (await this.findByAction(receipt.tenantId, receipt.clientActionId) || await this.findByReference(receipt.tenantId, receipt.processId, receipt.saleId, receipt.statementReference)) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "accounting_reference_conflict", "Esta prestação de contas já foi registrada.");
    }
    this.rows.push(structuredClone(receipt));
  }
  hasEntry(tenantId: string, entryId: string) { return this.rows.some((row) => row.tenantId === tenantId && row.entryId === entryId); }
  snapshot(tenantId: string) {
    const before = this.rows.filter((row) => row.tenantId === tenantId);
    return () => { for (let index = this.rows.length - 1; index >= 0; index--) if (this.rows[index].tenantId === tenantId) this.rows.splice(index, 1); this.rows.push(...before); };
  }
  reset() { this.rows.length = 0; }
}
const memoryStore = new MemoryAuctionAccountingStore();
export const getMemoryAuctionAccountingStoreForTests = () => memoryStore;
