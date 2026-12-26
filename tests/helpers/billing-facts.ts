export function billingProcessFixture(yardId: string, enteredAt: Date | null = null, adjustmentCount = 0, reversalCount = 0) {
  return {
    yard_id: yardId, branch_id: null, yard: null, branch: null, vehicle_plate: null,
    vehicle_brand: null, vehicle_model: null, entered_at: enteredAt, releases: [],
    _count: { charges: adjustmentCount, settlement_reversals: reversalCount },
  };
}

export function billingChargeFixture(amount: string, fiscalNumber?: string) {
  return {
    kind: "ADDITIONAL", billing_mode: null, description: null, service_catalog_id: null,
    quantity: "1", unit_amount: { toFixed: () => amount },
    fiscal_documents: fiscalNumber ? [{ number: fiscalNumber }] : [],
  };
}
