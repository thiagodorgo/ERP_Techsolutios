export type ClassificationType = "costCenter" | "origin" | "history";
export type ClassificationStatus = "all" | "active" | "inactive";
export type ClassificationFilter = "all" | "active" | "inactive" | "global" | "inUse" | "unused90";

export type ClassificationItem = {
  readonly id: string;
  readonly type: ClassificationType;
  readonly name: string;
  readonly description: string | null;
  readonly isActive: boolean;
  readonly isGlobal: boolean;
  readonly createdAt: string;
};

export type ClassificationUsage = {
  readonly id: string;
  readonly name: string;
  readonly isActive: boolean;
  readonly isGlobal: boolean;
  readonly openTitleCount: number;
  readonly openAmountCents: string;
  readonly lastUsedAt: string | null;
  readonly usedLast90Days: boolean;
  readonly monthlySeries: readonly { readonly month: string; readonly openAmountCents: string }[];
  readonly averageOpenAmountCents: string;
};

export type ClassificationPagination = { readonly limit: number; readonly offset: number; readonly total: number };
export type ClassificationList = { readonly items: ClassificationItem[]; readonly pagination: ClassificationPagination };
export type UsageReport = { readonly months: readonly string[]; readonly items: ClassificationUsage[] };

export type ClassificationQuery = {
  readonly search: string;
  readonly status: ClassificationStatus;
  readonly limit: number;
  readonly offset: number;
};

export type ClassificationApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

export type ClassificationPayload = {
  readonly name?: string;
  readonly description?: string;
  readonly kind?: "ORIGEM" | "HISTORICO";
  readonly isActive?: boolean;
};
