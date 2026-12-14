export type FinancialAbatement = {
  readonly id: string;
  readonly tenantId: string;
  readonly titleId: string;
  readonly settlementEntryId: string;
  readonly amount: number;
  readonly reason: string;
  readonly reversesAbatementId?: string;
  readonly createdBy: string;
  readonly createdAt: Date;
};

export type CreateFinancialAbatementInput = Omit<FinancialAbatement, "id" | "createdAt">;
