import { M04_FINANCIAL_REPORT_CONTRACT } from "./m04-financial-report.contract.js";
import type { LegacyReconciliationReport, LegacyReconciliationSnapshot } from "./reconciliation.types.js";

/** A catraca financeira só decide entre o ensaio de virada e a janela final. Nunca abre produção sozinha. */
export type FinancialCutoverMode = "rehearsal1" | "final";

export const FINANCIAL_CUTOVER_CONTRACT_VERSION = "m04-financial-cutover@1";

type Sha256 = string;

export type FinancialCutoverDestinationTable = {
  readonly sourceTable: string;
  /** Chave de origem inventariada; cada uma deve cair em exatamente um destino. */
  readonly sourceKeys: readonly string[];
  readonly workKeys: readonly string[];
  readonly historyKeys: readonly string[];
  readonly holdKeys: readonly string[];
  readonly structureOnlyKeys: readonly string[];
};

export type FinancialCutoverDestinations = {
  readonly tables: readonly FinancialCutoverDestinationTable[];
  /** Cobertura do acervo: cada original tem hash conferido no manifesto privado. */
  readonly archive: readonly { readonly sourceKey: string; readonly sha256: Sha256; readonly verified: boolean }[];
};

export type FinancialCutoverHold = {
  readonly reference: string;
  readonly reasonCode: string;
  readonly ownerRef: string;
  readonly dueAt: string;
  readonly blocksCutover: boolean;
};

export type FinancialCutoverAcceptance = {
  readonly id: string;
  readonly module: string;
  readonly capabilityId: string;
  readonly head: string;
  readonly job: string;
  readonly status: "passed" | "blocked";
};

export type FinancialCutoverRouteAtomicity = {
  readonly route: string;
  /** Resposta de erro medida; estado antes/depois deve ser idêntico. */
  readonly errorStatus: number;
  readonly beforeSha256: Sha256;
  readonly afterSha256: Sha256;
};

export type FinancialCutoverPrintParity = {
  readonly document: string;
  readonly legacySource: string;
  readonly fields: readonly string[];
  readonly legacyFields: readonly string[];
  readonly titlesAndFixedTextsMatch: boolean;
  readonly layoutMatch: boolean;
};

export type FinancialCutoverScreenCell = {
  readonly category: string;
  readonly screen: string;
  readonly action: string;
  readonly permissionKey: string;
  readonly serverProved: boolean;
  readonly uiProved: boolean;
  readonly appearances: readonly ("A" | "B" | "C")[];
  readonly respectsActorAccessUnit: boolean;
};

export type FinancialCutoverGatewayProbe = {
  readonly credentialRemoved: boolean;
  readonly importerOldGatewayCalls: number;
};

export type FinancialCutoverRehearsal = {
  readonly id: string;
  readonly environment: string;
  readonly capacityPercent: number;
  readonly freezeConfirmed: boolean;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly restoreSeconds: number;
  readonly postOpenSeconds: number;
  readonly snapshotSha256: Sha256;
  readonly rollbackSha256: Sha256;
  /** Fatos confirmados pós-abertura reentrados no destino sem duplicidade. */
  readonly postOpenFactsRecoveredOnce: boolean;
};

export type FinancialCutoverFinancialEffect = {
  readonly settlementKey: string;
  readonly patio: string;
  readonly gestor: string;
  readonly titleCount: number;
  readonly entryCount: number;
  readonly payoutSetCount: number;
};

/** Fotografia da cobrança antiga (D11/Q16). Ausência de resultado não equivale a recusa documentada. */
export type FinancialCutoverOpenCharge = {
  readonly obligationKey: string;
  readonly instrumentKey: string;
  readonly currency: string;
  readonly balanceCents: string;
  readonly cancelOutcome: "CONFIRMED" | "REFUSED_OR_UNPROVEN";
  readonly canceled: boolean;
  readonly cancelEvidenceRef: string;
  readonly reissueLinked: boolean;
  readonly riskListed: boolean;
  readonly dailyStatementCovered: boolean;
};

export type FinancialCutoverCloudKeyRotation = {
  readonly confirmed: boolean;
  readonly emittedByRef: string;
  readonly effectiveAt: string;
};

/** Prova privada de grupo: cada lado apura as seis coordenadas em centavos inteiros. */
export type FinancialCutoverMoneyGroup = {
  readonly groupRef: string;
  readonly field: "calculated" | "charged" | "paid" | "refunded" | "net" | "balance";
  readonly process: string;
  readonly account: string;
  readonly month: string;
  readonly beneficiaryRef: string;
  readonly sourceCents: string;
  readonly targetCents: string;
  readonly differenceCents: string;
};

export type FinancialCutoverMoneyField = "calculated" | "charged" | "paid" | "refunded" | "net" | "balance";

/** Aceite financeiro escrito por área: signatário designado, habilitado e independente do executor. */
export type FinancialCutoverMoneyAcceptance = {
  readonly field: FinancialCutoverMoneyField;
  readonly groupRef: string;
  readonly process: string;
  readonly account: string;
  readonly month: string;
  readonly beneficiaryRef: string;
  readonly differenceCents: string;
  readonly justification: string;
  readonly acceptedByRef: string;
  readonly acceptedAtMs: number;
  readonly actorId: string;
};

/** Entrada privada da catraca. Lida por arquivo local explícito; nunca tem credencial nem ator. */
export type FinancialCutoverEvidence = {
  readonly mode: FinancialCutoverMode;
  readonly sourceSnapshotSha256: Sha256;
  readonly manifestSha256: Sha256;
  readonly transformerVersions: readonly string[];
  readonly dictionaryVersions: readonly string[];
  readonly approvedHead: string;
  /** Testemunho persistido do relatório do motor, conferido pelo executor autenticado. */
  readonly reconciliationWitness: {
    readonly batchId: string;
    readonly integritySha256: Sha256;
    readonly generatedAtMs: number;
    readonly executorId: string;
    readonly financeDesigneeId: string;
    readonly canAcceptFinancialDifferenceAtAct: boolean;
    readonly attemptStartedAtMs: number;
    readonly readCompletedAtMs: number;
    readonly generateOutcome: "committed" | "failed";
  };
  readonly snapshot: LegacyReconciliationSnapshot;
  readonly destinations: FinancialCutoverDestinations;
  readonly holds: readonly FinancialCutoverHold[];
  readonly acceptances: readonly FinancialCutoverAcceptance[];
  readonly routeAtomicity: readonly FinancialCutoverRouteAtomicity[];
  readonly printParity: readonly FinancialCutoverPrintParity[];
  readonly screenMatrix: readonly FinancialCutoverScreenCell[];
  readonly gatewayProbe: FinancialCutoverGatewayProbe;
  readonly rehearsals: readonly FinancialCutoverRehearsal[];
  readonly financialEffects: readonly FinancialCutoverFinancialEffect[];
  readonly openChargesAtCutover: readonly FinancialCutoverOpenCharge[];
  readonly moneyGroups: readonly FinancialCutoverMoneyGroup[];
  readonly moneyAcceptances: readonly FinancialCutoverMoneyAcceptance[];
  readonly legacyCloudKeyRotated: FinancialCutoverCloudKeyRotation;
};

export type FinancialCutoverPublicDimensionState = "ready" | "blocked";

/** Contexto confiável fornecido pelo executor autenticado; nunca vem do arquivo de entrada. */
export type FinancialCutoverContext = {
  /** Identidade pública emitida pelo executor ANTES e independente da fonte. */
  readonly publicRunId: string;
  readonly utcAt: string;
};

export type FinancialCutoverPublicReport = {
  readonly version: string;
  readonly head: string;
  readonly sourceSnapshotSha256: Sha256;
  readonly manifestSha256: Sha256;
  readonly publicRunId: string;
  readonly utcAt: string;
  readonly mode: FinancialCutoverMode;
  readonly states: {
    readonly reconciliation: FinancialCutoverPublicDimensionState;
    readonly destinations: FinancialCutoverPublicDimensionState;
    readonly money: FinancialCutoverPublicDimensionState;
    readonly holds: FinancialCutoverPublicDimensionState;
    readonly acceptances: FinancialCutoverPublicDimensionState;
    readonly gateway: FinancialCutoverPublicDimensionState;
    readonly screens: FinancialCutoverPublicDimensionState;
    readonly prints: FinancialCutoverPublicDimensionState;
    readonly rehearsals: FinancialCutoverPublicDimensionState;
  };
  readonly overall: "ready" | "blocked";
  readonly blockers: readonly string[];
  readonly notices: readonly string[];
  readonly counts: {
    readonly acceptances: number;
    readonly screens: number;
    readonly prints: number;
  };
  readonly rehearsalSeconds: readonly { readonly restore: number; readonly postOpen: number }[];
  readonly oldGatewayCalls: number;
  readonly credentialRemoved: boolean;
  readonly sourceRawDataPublished: false;
  readonly mechanismApproved: true;
};

/**
 * Chave de primeiro nível permitida no DTO público. Qualquer chave fora desta lista bloqueia a
 * publicação; o validador final recusa chave proibida (ex.: `tenantId`, `path`, `rawSource`).
 */
export const FINANCIAL_CUTOVER_PUBLIC_REPORT_KEYS = Object.freeze([
  "version",
  "head",
  "sourceSnapshotSha256",
  "manifestSha256",
  "publicRunId",
  "utcAt",
  "mode",
  "states",
  "overall",
  "blockers",
  "notices",
  "counts",
  "rehearsalSeconds",
  "oldGatewayCalls",
  "credentialRemoved",
  "sourceRawDataPublished",
  "mechanismApproved",
] as const);

export type FinancialCutoverPublicReportKey = (typeof FINANCIAL_CUTOVER_PUBLIC_REPORT_KEYS)[number];

export const FINANCIAL_CUTOVER_EVIDENCE_VERSION = M04_FINANCIAL_REPORT_CONTRACT.version;

/** Molde do contrato do produtor: a catraca confere o relatório que o motor já emitiu, não inventa dinheiro. */
export type FinancialCutoverReconciledReport = LegacyReconciliationReport;