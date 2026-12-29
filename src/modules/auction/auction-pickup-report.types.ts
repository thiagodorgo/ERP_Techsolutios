export type AuctionPickupReportFilters = {
  readonly source: "current" | "legacy";
  readonly releasedFrom?: Date;
  readonly releasedToExclusive?: Date;
  readonly yardId?: string;
  readonly branchId?: string;
  readonly plate?: string;
  readonly dfe?: string;
  // `documents_pending` entra na parte das cabeças de documento (plano §3.2; dependência §9.1 do produtor).
  readonly status: "all" | "dfe_missing";
  readonly limit: number;
  readonly offset: number;
  readonly sort: "released_at" | "entered_at" | "plate";
  readonly order: "asc" | "desc";
};

export type PickupFiscalHead = {
  readonly type: string | null;
  readonly number: string | null;
  readonly issuedAt: Date | null;
  readonly status: string | null;
};

export type PickupReleaseTermHead = {
  readonly documentId: string;
  readonly version: number;
  readonly issuedAt: Date;
};

export type AuctionPickupReportRow = {
  readonly id: string;
  readonly processId: string | null;
  readonly eventId: string | null;
  readonly lotNumber: string | null;
  readonly seal: string | null;
  readonly plate: string | null;
  readonly brand: string | null;
  readonly model: string | null;
  readonly color: string | null;
  readonly vehicleType: string | null;
  readonly removalDocument: string | null;
  readonly chassis: string | null;
  readonly processStatus: string | null;
  readonly ownerName: string | null;
  readonly ownerPartyId?: string | null;
  readonly collectorName?: string | null;
  readonly collectorPartyId?: string | null;
  readonly releaseTerm?: PickupReleaseTermHead;
  readonly uopName: string | null;
  readonly yardId: string | null;
  readonly yardName: string | null;
  readonly branchId: string | null;
  readonly branchName: string | null;
  readonly enteredAt: Date | null;
  readonly releasedAt: Date;
  readonly dfe: PickupFiscalHead | null;
  readonly transportModality: string | null;
  readonly soldAmount: string | null;
  readonly historical?: {
    readonly buyer: string | null;
    readonly amountPendingReview: boolean;
  };
};

export type AuctionPickupReportPage = {
  readonly items: readonly AuctionPickupReportRow[];
  readonly total: number;
  readonly summary: {
    readonly exactTotal: string | null;
    readonly pendingReviewCount?: number;
  };
};
