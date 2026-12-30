import type { BillingMoneyRow } from "./billing.money.js";

export interface BillingRow extends BillingMoneyRow {
  yardId?: string | null;
  yardName?: string | null;
  branchId?: string | null;
  branchName?: string | null;
  source?: "erp" | "historical";
  date?: string;
  paymentDate?: string;
  eventKind?: "receipt" | "reversal";
  enteredAt?: string;
  exitedAt?: string;
  plate?: string | null;
  removalDocumentNumber?: string | null;
  ownerName?: string | null;
  brand?: string | null;
  model?: string | null;
  vehicleTypeName?: string | null;
  description?: string | null;
  serviceCatalogId?: string | null;
  chargeType?: string | null;
  quantity?: string;
  serviceQuantityFact?: { chargeId: string; receiptId: string };
  unitAmount?: string;
  selected?: boolean;
  days?: number;
  adjusted?: boolean;
  publicDfeReference?: readonly string[];
}

export interface HistoricalBillingRows {
  rows: BillingRow[];
  pendingReviewCount: number;
}
