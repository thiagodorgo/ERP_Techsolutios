import type { ChargeStatementView } from "../../src/modules/patios/charges/charges.types";
const TARIFF_UUID = "550e8400-e29b-41d4-a716-446655440000";
const ADJ_TARGET_UUID = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";
export const STATEMENT: ChargeStatementView = {
  processId: "p1",
  currency: "BRL",
  lines: [
    { id: "l-removal", serviceCatalogName: null, billingMode: null, informedQuantity: null, franchiseApplied: null, capApplied: null, capReached: null, kind: "REMOVAL", kindLabel: "Remoção", periodSeq: null, refDate: "2026-07-19", description: "Remoção do veículo", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00", currency: "BRL", tariffId: null, adjustmentOfChargeId: null, settledAt: null },
    { id: "l-daily-3", serviceCatalogName: null, billingMode: null, informedQuantity: null, franchiseApplied: null, capApplied: null, capReached: null, kind: "DAILY", kindLabel: "Diária", periodSeq: 3, refDate: "2026-07-20", description: null, quantity: "1.00", unitAmount: "50.00", totalAmount: "50.00", currency: "BRL", tariffId: TARIFF_UUID, adjustmentOfChargeId: null, settledAt: null },
    { id: "l-daily-4", serviceCatalogName: null, billingMode: null, informedQuantity: null, franchiseApplied: null, capApplied: null, capReached: null, kind: "DAILY", kindLabel: "Diária", periodSeq: 4, refDate: "2026-07-21", description: null, quantity: "1.00", unitAmount: "50.00", totalAmount: "50.00", currency: "BRL", tariffId: TARIFF_UUID, adjustmentOfChargeId: null, settledAt: null },
    { id: "l-adj", serviceCatalogName: null, billingMode: null, informedQuantity: null, franchiseApplied: null, capApplied: null, capReached: null, kind: "ADJUSTMENT", kindLabel: "Ajuste (correção retroativa)", periodSeq: null, refDate: null, description: "Estorno de diária indevida", quantity: "1.00", unitAmount: "50.00", totalAmount: "-50.00", currency: "BRL", tariffId: null, adjustmentOfChargeId: ADJ_TARGET_UUID, settledAt: null },
  ],
  subtotals: [
    { kind: "REMOVAL", kindLabel: "Remoção", total: "150.00", paid: "0.00", balance: "150.00" },
    { kind: "DAILY", kindLabel: "Diária", total: "100.00", paid: "0.00", balance: "100.00" },
    { kind: "ADJUSTMENT", kindLabel: "Ajuste (correção retroativa)", total: "-50.00", paid: "0.00", balance: "-50.00" },
  ],
  total: "200.00",
  paidTotal: "0.00",
  balance: "200.00",
  asOfSource: "now",
  projectedLines: null,
  projectedTotal: null,
  projectedBalance: null,
  projectionBlocked: null,
  cap: { model: "ROLLING_24H", cap: "THIRTY_DAYS_LEGACY", capCount: 30, nDue: 32, nCharged: 32, nAccrue: 30, capReached: true, dailyFreeAllowance: null, dailyItemCap: null },
  asOf: "2026-07-27T12:00:00.000Z",
  reconciliationPending: true,
  overAccruedDailies: 2,
};
