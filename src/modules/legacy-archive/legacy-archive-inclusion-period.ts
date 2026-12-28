export interface LegacyArchiveInclusionPeriodInput {
  readonly origin: "waiting" | "excluded";
  readonly declaredEntryAt: Date;
  readonly approvedAt: Date | null;
  readonly confirmedAt: Date | null;
}

export type LegacyArchiveInclusionPeriod = {
  readonly declaredEntryAt: Date;
} & (
  | { readonly blocked: true; readonly billingStartAt: null }
  | { readonly blocked: false; readonly billingStartAt: Date }
);

/** The caller supplies dates from a valid approval and review, or null when either is missing or invalid. */
export function resolveLegacyArchiveInclusionPeriod(
  input: LegacyArchiveInclusionPeriodInput,
): LegacyArchiveInclusionPeriod {
  const { origin, declaredEntryAt, approvedAt, confirmedAt } = input;

  if (approvedAt === null || confirmedAt === null) {
    return { blocked: true, declaredEntryAt, billingStartAt: null };
  }

  return {
    blocked: false,
    declaredEntryAt,
    billingStartAt: origin === "excluded" ? approvedAt : declaredEntryAt,
  };
}
