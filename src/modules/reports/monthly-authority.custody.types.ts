export type MonthlyCustodyWindow = {
  readonly from: Date;
  readonly toExclusive: Date;
};

// The reader supplies the effective set of yards and any narrower report filter.
export type MonthlyCustodyScope = {
  readonly allowedYardIds: readonly string[];
  readonly yardId?: string;
};

type CustodyEventTime = { readonly seq: number; readonly at: Date };

export type MonthlyCustodyEvent = CustodyEventTime & (
  | { readonly type: "RELEASE" | "PRESENTATION" }
  | {
    readonly type: "STATUS_CHANGE";
    readonly from: string;
    readonly to: string;
    readonly reason?: string;
  }
  | { readonly type: "YARD_TRANSFER"; readonly phase?: string }
);

export type MonthlyCustodyTransfer = {
  readonly id: string;
  readonly fromYardId: string;
  readonly toYardId: string;
} & (
  | { readonly status: "RECEIVED"; readonly closedAt: Date }
  | { readonly status: "CANCELLED"; readonly closedAt: Date }
  | { readonly status: "IN_TRANSIT"; readonly closedAt: null }
);

export type MonthlyCustodyExit = {
  readonly kind: "OTHER_DESTINATION" | "JUDICIAL" | "AUCTION_PICKUP";
  readonly at: Date;
};

// Facts of one canonical process. The reader separates legacy classification from native custody events.
export type MonthlyCustodyInput = {
  readonly enteredAt: Date | null;
  readonly yardId: string;
  readonly events: readonly MonthlyCustodyEvent[];
  readonly exits: readonly MonthlyCustodyExit[];
  readonly transfers: readonly MonthlyCustodyTransfer[];
  readonly voidedAt?: Date;
  readonly legacyRecyclingAt?: Date;
};

export type MonthlyCustodyFact = {
  readonly at: Date;
  readonly yardId: string;
};

export type MonthlyCustodyCoverage =
  | "yard_fact_out_of_scope"
  | "legacy_yard_transfer"
  | "legacy_recycling_exit_unverified";

export type MonthlyCustodyPosition = {
  // Authorized facts as of the cutoff, including dates before the reporting window.
  readonly entry: MonthlyCustodyFact | null;
  readonly exit: MonthlyCustodyFact | null;
  readonly inYardId: string | null;
  readonly recolhido: boolean;
  readonly liberado: boolean;
  readonly coverage: readonly MonthlyCustodyCoverage[];
};
