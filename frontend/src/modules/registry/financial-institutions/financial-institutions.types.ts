export type FinancialInstitutionItem = {
  readonly id: string;
  readonly name: string;
  readonly isActive: boolean;
  readonly aliases: readonly string[];
  readonly isGlobal: boolean;
  readonly processCount: number;
  readonly createdByName: string | null;
  readonly createdAt: string;
  readonly updatedAt?: string;
};

export type FinancialInstitutionApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

export type FinancialInstitutionPayload = {
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly is_active?: boolean;
};
