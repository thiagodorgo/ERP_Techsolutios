export const LEGACY_RECONCILIATION_MONEY_FIELDS = [
  "calculated", "charged", "paid", "refunded", "net", "balance",
] as const;
export type LegacyReconciliationMoneyField = (typeof LEGACY_RECONCILIATION_MONEY_FIELDS)[number];

export type LegacyMoneyAmounts = {
  calculatedCents: string;
  chargedCents: string;
  paidCents: string;
  refundedCents: string;
  netCents: string;
  balanceCents: string;
};

export type LegacyMoneyExplanation = {
  readonly field: LegacyReconciliationMoneyField;
  readonly originalDifferenceCents: string;
  readonly justification: string;
  readonly acceptedBy: string;
};

export type LegacyReconciliationSnapshot = {
  readonly geographicProjection?: import("./importers/geographic.js").LegacyGeographyProjection;
  readonly batchId: string;
  tables: Array<{
    readonly sourceTable: string;
    sourceKeys: string[];
    preservedKeys: string[];
    heldKeys: string[];
    structureOnlyKeys: string[];
  }>;
  money: Array<{
    settlementKey: string;
    recordClass: string;
    group: { process: string; account: string; month: string; beneficiary: string };
    source: LegacyMoneyAmounts;
    target: LegacyMoneyAmounts;
  }>;
  geography?: readonly { sourceTable: string; sourceKey: string; field: string; sourceValue: unknown; targetValue: unknown }[];
  moneyExplanations?: readonly LegacyMoneyExplanation[];
  fiscal: Array<{
    documentKey: string;
    type: string;
    series: string;
    status: string;
    sourceCount: number;
    targetCount: number;
  }>;
  media: Array<{
    referenceKey: string;
    objectPresent: boolean;
    requiredForCutover: boolean;
  }>;
  parity: Array<{
    reportCode: string;
    sourceCents: string;
    targetCents: string;
  }>;
};

export type LegacyReconciliationBlocker = {
  readonly code: "GEOGRAPHY_FIELD_MISMATCH" | "MONEY_UNEXPLAINED" | "COUNT_UNEXPLAINED" | "FISCAL_UNEXPLAINED" | "MEDIA_REQUIRED_MISSING" | "PARITY_UNEXPLAINED";
  readonly dimension: string;
  readonly differenceCents?: string;
  readonly differenceCount?: number;
  readonly sourceRef?: string;
};

export type LegacyReconciliationReport = {
  readonly version: "legacy_reconciliation@1" | "legacy_reconciliation@2";
  readonly batchId: string;
  readonly geography?: Readonly<Record<string, number>>;
  readonly status: "ready" | "blocked";
  readonly counts: {
    readonly tables: readonly {
      readonly sourceTable: string;
      readonly sourceCount: number;
      readonly preservedCount: number;
      readonly heldCount: number;
      readonly structureOnlyCount: number;
      readonly missingCount: number;
      readonly unexpectedCount: number;
      readonly closed: boolean;
    }[];
    readonly closedTables: number;
    readonly missingKeys: number;
    readonly unexpectedKeys: number;
  };
  readonly money: {
    readonly totals: Record<LegacyReconciliationMoneyField, {
      readonly sourceCents: string;
      readonly targetCents: string;
      readonly differenceCents: string;
    }>;
    readonly groups: readonly {
      readonly processRef: string;
      readonly accountRef: string;
      readonly month: string;
      readonly beneficiaryRef: string;
      readonly differenceCents: string;
    }[];
    readonly explanations: readonly {
      readonly field: LegacyReconciliationMoneyField;
      readonly differenceCents: string;
      readonly justification: string;
      readonly acceptedByRef: string;
    }[];
    readonly unexplainedDifferenceCents: string;
    readonly uniqueSettlements: number;
    readonly duplicateSettlementsIgnored: number;
    readonly excludedTestRows: number;
  };
  readonly fiscal: {
    readonly groups: readonly {
      readonly type: string;
      readonly series: string;
      readonly status: string;
      readonly sourceCount: number;
      readonly targetCount: number;
      readonly differenceCount: number;
    }[];
    readonly differenceCount: number;
  };
  readonly media: {
    readonly references: number;
    readonly objects: number;
    readonly missing: number;
    readonly requiredMissing: number;
  };
  readonly parity: readonly {
    readonly reportCode: string;
    readonly sourceCents: string;
    readonly targetCents: string;
    readonly differenceCents: string;
  }[];
  readonly blockers: readonly LegacyReconciliationBlocker[];
  readonly integritySha256: string;
};
