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

/** An independently read source or ledger effect. A Pátio/Gestor pair is one origin. */
export type M04ReconciliationMoneyEffect = {
  readonly origin: import("./importers/m04.js").LegacyM04Origin;
  readonly effect: import("./importers/m04.js").LegacyM04Effect;
  readonly account: string;
  readonly month: string;
  readonly status: import("../financial-titles/financial-title.types.js").FinancialTitleStatus;
  readonly currency: string;
  readonly process?: string;
  readonly yard?: string;
  readonly branch?: string;
  readonly direction?: string;
  readonly cents: string;
};

/** Célula de dinheiro da origem, guardada no acervo, que entra na composição de um valor do relatório. */
export type LegacyMoneyCell = {
  readonly sourceTable: string;
  readonly sourceColumn: string;
  readonly sourceKey: string;
  /** A célula entra subtraindo. */
  readonly negative?: boolean;
};

/** O que a carga levou e o retrato não detalha, resumido do banco para a volta depois de abrir reler. */
export type LegacyCarriedParts = {
  readonly media?: { readonly references: number; readonly objects: number; readonly sha256: string };
  readonly geography?: { readonly records: number; readonly maps: number; readonly issues: number; readonly sha256: string };
  readonly testRows?: { readonly count: number; readonly sha256: string };
};

export type M03ReconciliationMoneyFact = {
  readonly obligationKey: string;
  readonly settlementKey: string;
  readonly currency: string;
  readonly process: string;
  readonly account: string;
  readonly month: string;
  readonly beneficiary: string;
  readonly state: string;
  readonly amounts: LegacyMoneyAmounts;
  /** De quais células do acervo sai cada valor. Sem as seis composições, a volta não relê o grupo. */
  readonly cells?: Readonly<Record<LegacyReconciliationMoneyField, readonly LegacyMoneyCell[]>>;
};

export type M03ReconciliationMoneySnapshot = {
  readonly source: readonly M03ReconciliationMoneyFact[];
  readonly target: readonly M03ReconciliationMoneyFact[];
};

type M03MoneyTotals = Record<LegacyReconciliationMoneyField, {
  readonly sourceCents: string;
  readonly targetCents: string;
  readonly differenceCents: string;
}>;

export type M03ReconciliationMoneyReport = {
  readonly currencies: readonly { readonly currency: string; readonly totals: M03MoneyTotals }[];
  readonly groups: readonly { readonly groupRef: string; readonly currency: string; readonly totals: M03MoneyTotals }[];
  readonly duplicateSettlementsIgnored: number;
  readonly mismatchedSettlements: number;
  readonly incompleteFacts: number;
  /** Referências das células que formam cada valor de cada grupo no ERP. Ausente em relatório antigo. */
  readonly composition?: readonly { readonly groupRef: string; readonly field: LegacyReconciliationMoneyField; readonly cells: readonly string[] }[];
};

export type LegacyMoneyExplanation = {
  readonly field: LegacyReconciliationMoneyField;
  readonly originalDifferenceCents: string;
  readonly justification: string;
  readonly acceptedBy: string;
};

export const LEGACY_RECONCILIATION_M06_VERSION = "legacy_reconciliation_m06@1";
export const LEGACY_RECONCILIATION_M04_VERSION = "m04_reconciliation@1";
export type PersistableLegacyReconciliationReport = LegacyReconciliationReport | (
  ReturnType<typeof import("./reconciliation.engine.js").reconcileM04Report> & { readonly batchId: string }
);
export const LEGACY_COMBINED_RECONCILIATION_VERSIONS = ["legacy_reconciliation@1", LEGACY_RECONCILIATION_M06_VERSION] as const;
export type LegacyReconciliationVersion = "legacy_reconciliation@1" | "legacy_reconciliation@2" | typeof LEGACY_RECONCILIATION_M06_VERSION;

export type LegacyReconciliationSnapshot = {
  readonly reportVersion?: typeof LEGACY_RECONCILIATION_M06_VERSION;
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
  readonly m03Money?: M03ReconciliationMoneySnapshot;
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
    readonly cells?: readonly LegacyMoneyCell[];
  }>;
  readonly carried?: LegacyCarriedParts;
};

export type LegacyReconciliationBlocker = {
  readonly code: "GEOGRAPHY_FIELD_MISMATCH" | "MONEY_UNEXPLAINED" | "COUNT_UNEXPLAINED" | "FISCAL_UNEXPLAINED" | "MEDIA_REQUIRED_MISSING" | "PARITY_UNEXPLAINED";
  readonly dimension: string;
  readonly differenceCents?: string;
  readonly differenceCount?: number;
  readonly sourceRef?: string;
};

export type LegacyReconciliationReport = {
  readonly version: LegacyReconciliationVersion;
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
    /** Ausente em relatório antigo: a volta segue pendente nessas partes. */
    readonly carried?: LegacyCarriedParts;
  };
  readonly money: {
    readonly m03?: M03ReconciliationMoneyReport;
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
    readonly cells?: readonly string[];
  }[];
  readonly blockers: readonly LegacyReconciliationBlocker[];
  readonly integritySha256: string;
};

/** Receipt emitted by a capability owner; integer values remain exact decimal strings. */
export type LegacyCutoverCapabilityReceipt = {
  readonly module: string;
  readonly capability_id: string;
  readonly contract_version: string;
  readonly approved_head: string;
  readonly transformer_version: string;
  readonly test_run: string;
  readonly ci_run: string;
  readonly source_count: string;
  readonly target_count: string;
  readonly held_count: string;
  readonly structure_only_count: string;
  readonly money_difference_cents: string;
  readonly blocking_issues: number;
  readonly decision_refs: readonly string[];
  readonly integrity_sha256: string;
  readonly snapshot_sha256: string;
  readonly kind: "technical_provisional" | "acceptance";
  readonly status: "passed" | "blocked";
  readonly head_reachable: boolean;
  readonly current: boolean;
};

export type LegacyCutoverReadinessReport = {
  readonly status: "ready" | "blocked";
  readonly blockers: readonly string[];
};

export const M10_PARITY_REPORT_VERSION = "m10_parity@1";
export type M10ParityDimension = "map_integrity" | "field_parity";
export type M10ParityStatus = "ok" | "blocked" | "nothing_compared";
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

export type M10Counts = { acervo: number; compared: number; held: number };

export function provesM10Comparison(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { acervo, compared, held } = value as Partial<M10Counts>;
  // Uma origem pode ter campos comparados e retidos. Mapas sem acervo também contam como retidos.
  return typeof acervo === "number" && Number.isSafeInteger(acervo) &&
    typeof compared === "number" && Number.isSafeInteger(compared) && compared > 0 && compared <= acervo &&
    typeof held === "number" && Number.isSafeInteger(held) && held >= 0;
}

type M10ParityDifferences = {
  status: M10ParityStatus;
  acervo: number;
  compared: number;
  held: number;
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
  overallStatus: M10ParityStatus;
  integritySha256: string;
  generatedAt: string;
};

export interface M10ParityRepository {
  generate(tenantId: string, batchId: string, actorId: string): Promise<M10ParityReport>;
}
