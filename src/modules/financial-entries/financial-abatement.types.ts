/** "legacy": diferença da conta quitada por valor menor no sistema antigo. Não é desconto dado aqui, e só a carga a grava. */
export type FinancialAbatementOrigin = "standard" | "legacy";

export type FinancialAbatement = {
  readonly id: string;
  readonly tenantId: string;
  readonly titleId: string;
  readonly settlementEntryId: string;
  readonly amount: number;
  readonly reason: string;
  readonly reversesAbatementId?: string;
  readonly origin: FinancialAbatementOrigin;
  /** Vazio só na origem do sistema antigo, quando ele não registrou quem baixou. */
  readonly createdBy?: string;
  readonly createdAt: Date;
};

export type CreateFinancialAbatementInput = Omit<FinancialAbatement, "id" | "createdAt" | "origin"> & {
  readonly origin?: FinancialAbatementOrigin;
};
