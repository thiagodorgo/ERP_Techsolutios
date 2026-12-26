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
  readonly code: "MONEY_UNEXPLAINED" | "COUNT_UNEXPLAINED" | "FISCAL_UNEXPLAINED" | "MEDIA_REQUIRED_MISSING" | "PARITY_UNEXPLAINED";
  readonly dimension: string;
  readonly differenceCents?: string;
  readonly differenceCount?: number;
};

export type LegacyReconciliationReport = {
  readonly version: "legacy_reconciliation@1";
  readonly batchId: string;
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

export const M10_PARITY_REPORT_VERSION = "m10_parity@1";
export type M10ParityDimension = "map_integrity" | "field_parity";
export type M10ParityStatus = "ok" | "blocked";
export type M10ParityDifferenceState = "different" | "target_missing" | "map_missing" | "map_duplicate";

export type M10ParityDifference = {
  sourceTable: string;
  fieldCode: string;
  state: M10ParityDifferenceState;
  historicalRecordId: string;
  targetId: string | null;
};

export type M10ParityFieldEntry = {
  sourceTable: string;
  fieldCode: string;
  owner: "M09";
  targetModel: string | null;
  normalizer: string | null;
  reasonCode?: string;
  compared: number;
  equal: number;
  normalizedEqual: number;
  different: number;
  targetMissing: number;
  mapMissing: number;
  mapDuplicate: number;
  held: number;
  notApplicable: number;
};

export type M10ParityMapEntry = {
  sourceTable: string;
  targetModel: string;
  owner: "M01" | "M02" | "M06" | "M08" | "M09" | "M13";
  reasonCode?: "sem_projecao_na_ref";
  acervo: number;
  mapOk: number;
  mapMissing: number;
  mapDuplicate: number;
  targetMissing: number;
  held: number;
  notApplicable: number;
};

type M10ParityDifferences = {
  differences: M10ParityDifference[];
  differencesOmitted: number;
};

export type M10ParitySnapshot = {
  map_integrity: {
    status: M10ParityStatus;
    result: M10ParityDifferences & { maps: M10ParityMapEntry[] };
  };
  field_parity: {
    status: M10ParityStatus;
    result: M10ParityDifferences & { fields: M10ParityFieldEntry[]; blockers: "projection_appeared"[] };
  };
};

export type M10ParityArchiveRecord = {
  id: string;
  source_system: string;
  source_table: string;
  source_key: string;
  branch_id: string | null;
  payload: unknown;
};

export type M10ParityMap = {
  source_system: string;
  source_table: string;
  source_key: string;
  target_model: string;
  target_id: string;
  import_batch_id: string;
};

export type M10ParityInspectionMap = Pick<M10ParityMap, "source_system" | "source_table" | "source_key"> & {
  run_id: string | null;
};

export type M10ParityTargets = ReadonlyMap<string, ReadonlyMap<string, Readonly<Record<string, unknown>>>>;

export type M10ParityReport = {
  reportVersion: typeof M10_PARITY_REPORT_VERSION;
  status: Record<M10ParityDimension, M10ParityStatus>;
  integritySha256: string;
  generatedAt: string;
};

export interface M10ParityRepository {
  generate(tenantId: string, batchId: string, actorId: string): Promise<M10ParityReport>;
}
