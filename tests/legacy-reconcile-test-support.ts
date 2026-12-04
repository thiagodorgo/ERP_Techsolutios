import type { LegacyReconciliationSnapshot } from "../src/modules/legacy-import/reconciliation.types.js";

export function syntheticReconciliationSnapshot(): LegacyReconciliationSnapshot {
  return {
    batchId: "00000000-0000-4000-8000-000000000001",
    tables: [{
      sourceTable: "synthetic_records",
      sourceKeys: ["row-1", "row-2"],
      preservedKeys: ["row-1"],
      heldKeys: ["row-2"],
      structureOnlyKeys: [],
    }],
    money: [{
      settlementKey: "settlement-1",
      recordClass: "historical",
      group: { process: "process-group", account: "account-group", month: "2026-11", beneficiary: "beneficiary-group" },
      source: { calculatedCents: "1200", chargedCents: "1100", paidCents: "1000", refundedCents: "100", netCents: "900", balanceCents: "100" },
      target: { calculatedCents: "1200", chargedCents: "1100", paidCents: "1000", refundedCents: "100", netCents: "900", balanceCents: "100" },
    }],
    fiscal: [{ documentKey: "fiscal-1", type: "NFSE", series: "S1", status: "confirmed", sourceCount: 1, targetCount: 1 }],
    media: [{ referenceKey: "media-1", objectPresent: true, requiredForCutover: true }],
    parity: [{ reportCode: "legacy-total", sourceCents: "1000", targetCents: "1000" }],
  };
}
