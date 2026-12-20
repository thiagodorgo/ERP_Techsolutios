export type ExternalLookupApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

export type ExternalLookupLimitItem = {
  readonly userId: string;
  readonly name: string;
  readonly dailyLimit: number;
  readonly usedToday: number;
  readonly unsettledToday: number;
  readonly remainingToday: number;
  readonly updatedAt: string;
};

export type ExternalLookupLimitPage = {
  readonly businessDate: string;
  readonly resetsAt: string;
  readonly items: readonly ExternalLookupLimitItem[];
  readonly nextCursor: string | null;
};

export type ExternalLookupLimitQuery = {
  readonly limit?: number;
  readonly cursor?: string;
};

export type ExternalLookupLimitUpdate = {
  readonly userId: string;
  readonly dailyLimit: number | null;
};
