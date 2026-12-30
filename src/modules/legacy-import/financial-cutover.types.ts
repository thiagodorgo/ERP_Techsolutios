import { z } from "zod";

import type { LegacyGeographyProjection } from "./importers/geographic.js";
import { M04_FINANCIAL_REPORT_CONTRACT } from "./m04-financial-report.contract.js";
import type { LegacyReconciliationReport, LegacyReconciliationSnapshot } from "./reconciliation.types.js";

/**
 * Contrato da catraca financeira. A entrada é fechada em toda a profundidade: campo ausente, vazio,
 * desconhecido, data inexistente ou chave a mais reprova a prova. Os tipos saem dos próprios
 * esquemas, para o que se compila e o que se confere em execução nunca divergirem.
 */
export const FINANCIAL_CUTOVER_CONTRACT_VERSION = "m04-financial-cutover@1";

const SHA256 = /^[0-9a-f]{64}$/;
const GIT_HEAD = /^[0-9a-f]{40}$/;
const CENTS = /^(0|-?[1-9][0-9]*)$/;
const UNSIGNED_CENTS = /^(0|[1-9][0-9]*)$/;

/** Instante UTC canônico. A ida e volta recusa data que não existe no calendário. */
export function isUtcInstant(value: string): boolean {
  const instant = Date.parse(value);
  return Number.isFinite(instant) && new Date(instant).toISOString() === value;
}

/** Prazo: dia civil existente ou instante UTC canônico. */
function isDueDate(value: string): boolean {
  return isUtcInstant(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00.000Z` : value);
}

const text = z.string().max(500).refine((value) => value.trim() !== "");
const sha256 = z.string().regex(SHA256);
const gitHead = z.string().regex(GIT_HEAD);
const cents = z.string().regex(CENTS);
const instant = z.string().refine(isUtcInstant);
const dueDate = z.string().refine(isDueDate);
const count = z.number().int().nonnegative().safe();
const epochMs = z.number().int().positive().safe();
const keys = z.array(text);
const versions = keys.min(1).refine((values) => new Set(values).size === values.length);

export const FINANCIAL_CUTOVER_MONEY_FIELDS = ["calculated", "charged", "paid", "refunded", "net", "balance"] as const;
const moneyField = z.enum(FINANCIAL_CUTOVER_MONEY_FIELDS);
/** Classe desconhecida reprova: "test" sai das somas do motor e não pode nascer de um valor novo. */
const countedRecordClass = z.enum(["open", "work", "historical", "both"]);
const recordClass = z.enum([...countedRecordClass.options, "test"]);

const amounts = z.object({
  calculatedCents: cents, chargedCents: cents, paidCents: cents, refundedCents: cents, netCents: cents, balanceCents: cents,
}).strict();
/** Células do acervo que formam um valor; com elas a volta depois de abrir relê o valor. */
const cells = z.array(z.object({
  sourceTable: text, sourceColumn: text, sourceKey: text, negative: z.boolean().optional(),
}).strict());
const m03Facts = z.array(z.object({
  obligationKey: text, settlementKey: text, currency: text, process: text, account: text, month: text,
  beneficiary: text, state: text, amounts,
  cells: z.object({ calculated: cells, charged: cells, paid: cells, refunded: cells, net: cells, balance: cells }).strict().optional(),
}).strict());

type GeographyRow = NonNullable<LegacyReconciliationSnapshot["geography"]>[number];

/** Retrato do motor M14, conferido por inteiro antes de o motor recalcular. */
const snapshot = z.object({
  reportVersion: z.literal("legacy_reconciliation_m06@1").optional(),
  /** Insumo do importador; o motor não o usa na conta e a catraca não decide nada por ele. */
  geographicProjection: z.custom<LegacyGeographyProjection>((value) => value !== null && typeof value === "object").optional(),
  batchId: text,
  tables: z.array(z.object({
    sourceTable: text, sourceKeys: keys, preservedKeys: keys, heldKeys: keys, structureOnlyKeys: keys,
  }).strict()),
  money: z.array(z.object({
    settlementKey: text,
    recordClass,
    group: z.object({ process: text, account: text, month: text, beneficiary: text }).strict(),
    source: amounts,
    target: amounts,
  }).strict()),
  geography: z.array(z.object({
    sourceTable: text, sourceKey: text, field: text, sourceValue: z.unknown(), targetValue: z.unknown(),
  }).strict().refine((row): row is GeographyRow => Object.hasOwn(row, "sourceValue") && Object.hasOwn(row, "targetValue"))).optional(),
  moneyExplanations: z.array(z.object({
    field: moneyField, originalDifferenceCents: cents, justification: text, acceptedBy: text,
  }).strict()).optional(),
  m03Money: z.object({ source: m03Facts, target: m03Facts }).strict().optional(),
  fiscal: z.array(z.object({
    documentKey: text, type: text, series: text, status: text, sourceCount: count, targetCount: count,
  }).strict()),
  media: z.array(z.object({ referenceKey: text, objectPresent: z.boolean(), requiredForCutover: z.boolean() }).strict()),
  parity: z.array(z.object({ reportCode: text, sourceCents: cents, targetCents: cents, cells: cells.optional() }).strict()),
  /** Copiado do relatório gravado da carga (`counts.carried`). */
  carried: z.object({
    media: z.object({ references: count, objects: count, sha256 }).strict().optional(),
    geography: z.object({ records: count, maps: count, issues: count, sha256 }).strict().optional(),
    testRows: z.object({ count, sha256 }).strict().optional(),
  }).strict().optional(),
}).strict();

/** Coordenada completa de um grupo monetário: o aceite e a composição citam exatamente esta tupla. */
const moneyCoordinates = {
  field: moneyField, recordClass: countedRecordClass, process: text, account: text, month: text, beneficiaryRef: text,
};
const screenIdentity = { category: text, screen: text, action: text };

/** Módulos cujos aceites o corte exige (plano, seção 0.1). Falta de um deles bloqueia. */
export const FINANCIAL_CUTOVER_REQUIRED_MODULES = ["M03", "M04", "M05", "M08", "M09", "M11", "M13", "M14"] as const;

/** Áreas que assinam o corte. O administrador do grupo consolida e não substitui nenhuma delas. */
export const FINANCIAL_CUTOVER_SIGNOFF_AREAS = ["finance", "operations", "security_data", "group_admin"] as const;

/** Cada seção é lida separadamente: uma seção inválida reprova todas as condições que dependem dela. */
export const FINANCIAL_CUTOVER_EVIDENCE_SECTIONS = {
  /** A catraca só decide entre o ensaio de virada e a janela final. Nunca abre produção sozinha. */
  mode: z.enum(["rehearsal1", "final"]),
  sourceSnapshotSha256: sha256,
  manifestSha256: sha256,
  transformerVersions: versions,
  dictionaryVersions: versions,
  approvedHead: gitHead,
  /** Testemunho persistido do relatório do motor, vinculado pelo executor autenticado. */
  reconciliationWitness: z.object({
    batchId: text,
    integritySha256: sha256,
    generatedAtMs: epochMs,
    executorId: text,
    financeDesigneeId: text,
    canAcceptFinancialDifferenceAtAct: z.boolean(),
    attemptStartedAtMs: epochMs,
    readCompletedAtMs: epochMs,
    generateOutcome: z.enum(["committed", "failed"]),
  }).strict(),
  /**
   * Inventário aprovado do que tem de ser provado, vinculado pelo executor autenticado como o
   * testemunho. É contra ele que a falta aparece: lista vazia só vale quando o inventário a declara.
   */
  approvedInventory: z.object({
    sourceTables: keys,
    acceptances: z.array(z.object({ module: text, capabilityId: text }).strict()),
    routes: keys,
    prints: keys,
    screens: z.array(z.object(screenIdentity).strict()),
    parityReports: keys,
    fiscalDocuments: keys,
    mediaReferences: keys,
    openCharges: z.array(z.object({ obligationKey: text, instrumentKey: text }).strict()),
    /** Único emissor aceito para a prova de rotação da chave antiga. */
    legacyTechnicalOwnerRef: text,
  }).strict(),
  snapshot,
  destinations: z.object({
    tables: z.array(z.object({
      /** Chave de origem inventariada; cada uma cai em exatamente um destino. */
      sourceTable: text, sourceKeys: keys, workKeys: keys, historyKeys: keys, holdKeys: keys, structureOnlyKeys: keys,
    }).strict()),
    /** Cobertura do acervo: cada original tem hash conferido no manifesto privado. */
    archive: z.array(z.object({ sourceTable: text, sourceKey: text, sha256, verified: z.boolean() }).strict()),
  }).strict(),
  /** Uma espera por chave retida. */
  holds: z.array(z.object({
    sourceTable: text, sourceKey: text, reference: text, reasonCode: text, ownerRef: text, dueAt: dueDate, blocksCutover: z.boolean(),
  }).strict()),
  acceptances: z.array(z.object({
    id: text, module: text, capabilityId: text, head: gitHead, job: text, status: z.enum(["passed", "blocked"]),
  }).strict()),
  areaSignoffs: z.array(z.object({
    area: z.enum(FINANCIAL_CUTOVER_SIGNOFF_AREAS), ownerRef: text, evidenceRef: text, acceptedAt: instant,
  }).strict()),
  /** Resposta de erro medida; estado antes/depois deve ser idêntico. */
  routeAtomicity: z.array(z.object({
    route: text, errorStatus: z.number().int().min(400).max(599), beforeSha256: sha256, afterSha256: sha256,
  }).strict()),
  printParity: z.array(z.object({
    document: text, legacySource: text, fields: keys.min(1), legacyFields: keys.min(1),
    titlesAndFixedTextsMatch: z.boolean(), layoutMatch: z.boolean(),
  }).strict()),
  screenMatrix: z.array(z.object({
    ...screenIdentity, permissionKey: text, serverProved: z.boolean(), uiProved: z.boolean(),
    appearances: z.array(z.enum(["A", "B", "C"])), respectsActorAccessUnit: z.boolean(),
  }).strict()),
  gatewayProbe: z.object({ credentialRemoved: z.boolean(), importerOldGatewayCalls: count }).strict(),
  rehearsals: z.array(z.object({
    id: text,
    environment: text,
    capacityPercent: count,
    freezeConfirmed: z.boolean(),
    startedAt: instant,
    endedAt: instant,
    restoreSeconds: z.number().finite(),
    postOpenSeconds: z.number().finite(),
    snapshotSha256: sha256,
    /** Hash do estado depois do rollback; restauração correta devolve o do retrato. */
    rollbackSha256: sha256,
    /** Fatos confirmados pós-abertura reentrados no destino sem duplicidade. */
    postOpenFactsRecoveredOnce: z.boolean(),
  }).strict()),
  /** O par Pátio/Gestor é uma origem só: um assentamento aparece uma única vez. */
  financialEffects: z.array(z.object({
    settlementKey: text, patio: text, gestor: text, titleCount: count, entryCount: count, payoutSetCount: count,
  }).strict()),
  /** Fotografia da cobrança antiga (D11/Q16). Ausência de resultado não equivale a recusa documentada. */
  openChargesAtCutover: z.array(z.object({
    obligationKey: text,
    instrumentKey: text,
    currency: z.string().regex(/^[A-Z]{3}$/),
    balanceCents: z.string().regex(UNSIGNED_CENTS),
    cancelOutcome: z.enum(["CONFIRMED", "REFUSED_OR_UNPROVEN"]),
    canceled: z.boolean(),
    /** Vazio é um estado possível do produtor; a condição própria o recusa com o código dela. */
    cancelEvidenceRef: z.string().max(500),
    reissueLinked: z.boolean(),
    riskListed: z.boolean(),
    dailyStatementCovered: z.boolean(),
  }).strict()),
  /** Apuração independente dos dois lados: uma linha por grupo e campo, inclusive com diferença zero. */
  moneyGroups: z.array(z.object({
    ...moneyCoordinates, groupRef: text, sourceCents: cents, targetCents: cents, differenceCents: cents,
  }).strict()),
  /** Aceite financeiro escrito: signatário designado, habilitado e independente do executor. */
  moneyAcceptances: z.array(z.object({
    ...moneyCoordinates,
    groupRef: text,
    batchId: text,
    head: gitHead,
    differenceCents: cents,
    justification: text,
    acceptedByRef: text,
    acceptedAtMs: epochMs,
    actorId: text,
    ownerRef: text,
    dueAt: dueDate,
  }).strict()),
  /**
   * Composição aprovada de cada relatório: os grupos que ele soma, com o sinal de cada diferença. `negative` diz que o
   * grupo entra subtraindo, como o custo no lucro; a diferença e o aceite seguem com o sinal do próprio grupo.
   */
  parityCompositions: z.array(z.object({
    reportCode: text,
    contributions: z.array(z.object({ ...moneyCoordinates, differenceCents: cents, negative: z.literal(true).optional() }).strict()),
  }).strict()),
  /** Pedido aberto para cada mídia ausente. */
  mediaRequests: z.array(z.object({ referenceKey: text, requestRef: text, dueAt: dueDate }).strict()),
  legacyCloudKeyRotated: z.object({ confirmed: z.boolean(), emittedByRef: text, effectiveAt: instant }).strict(),
} as const;

export const financialCutoverEvidenceSchema = z.object(FINANCIAL_CUTOVER_EVIDENCE_SECTIONS).strict();

/** Entrada privada da catraca. Lida por arquivo local explícito; nunca tem credencial nem ator. */
export type FinancialCutoverEvidence = z.infer<typeof financialCutoverEvidenceSchema>;
export type FinancialCutoverMode = FinancialCutoverEvidence["mode"];
export type FinancialCutoverRehearsal = FinancialCutoverEvidence["rehearsals"][number];
export type FinancialCutoverMoneyField = (typeof FINANCIAL_CUTOVER_MONEY_FIELDS)[number];
export type FinancialCutoverMoneyGroup = FinancialCutoverEvidence["moneyGroups"][number];
export type FinancialCutoverMoneyAcceptance = FinancialCutoverEvidence["moneyAcceptances"][number];

export const financialCutoverContextSchema = z.object({
  /** Identidade pública emitida pelo executor ANTES e independente da fonte. */
  publicRunId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/),
  utcAt: instant,
}).strict();

/** Contexto confiável fornecido pelo executor autenticado; nunca vem do arquivo de entrada. */
export type FinancialCutoverContext = z.infer<typeof financialCutoverContextSchema>;

export const FINANCIAL_CUTOVER_STATES = [
  "reconciliation", "destinations", "money", "holds", "acceptances", "gateway", "screens", "prints", "rehearsals",
] as const;
export type FinancialCutoverState = (typeof FINANCIAL_CUTOVER_STATES)[number];
export type FinancialCutoverPublicDimensionState = "ready" | "blocked";

/** Códigos públicos fixos. Nada fora desta lista sai no relatório. */
export const FINANCIAL_CUTOVER_BLOCKER_CODES = [
  "RUN_CONTEXT", "EVIDENCE_SHAPE",
  "RECONCILIATION_WITNESS", "RECONCILIATION_STALE",
  "CUTOVER_RAW_UNKNOWN", "CUTOVER_COUNT", "CUTOVER_GEOGRAPHY",
  "FISCAL_INVENTORY", "CUTOVER_FISCAL",
  "PARITY_INVENTORY", "CUTOVER_PARITY", "ROLLBACK_UNREADABLE",
  "MEDIA_INVENTORY", "MEDIA_REQUEST", "CUTOVER_MEDIA",
  "DESTINATION_PARTITION", "ARCHIVE_COVERAGE",
  "HOLD_ACCOUNTABILITY", "HOLD_BLOCKS_CUTOVER",
  "GROUP_ATTRIBUTION", "MONEY_ACCEPTANCE", "SETTLEMENT_COLLISION", "MULTIPLE_EFFECTS", "EFFECT_INVENTORY", "DUPLICATE_PAYOUT",
  "CHARGE_INVENTORY", "CUTOVER_CHARGE_RISK", "CUTOVER_CANCEL_EVIDENCE", "CUTOVER_REISSUE", "CUTOVER_STATEMENT",
  "ACCEPTANCE_INVENTORY", "ACCEPTANCE_HEAD", "AREA_SIGNOFF",
  "OLD_GATEWAY_ACTIVE", "IMPORTER_GATEWAY_CALL",
  "ROUTE_INVENTORY", "ROUTE_ATOMICITY",
  "SCREEN_INVENTORY", "SCREEN_EVIDENCE", "APPEARANCE_A", "APPEARANCE_B", "APPEARANCE_C",
  "PRINT_INVENTORY", "PRINT_ORDER",
  "REHEARSAL_COUNT", "REHEARSAL_DISTINCT", "REHEARSAL_ORDER", "REHEARSAL_TIMING", "REHEARSAL_CAPACITY",
  "FREEZE_UNCONFIRMED", "RESTORE_TIME", "RESTORE_HASH", "POST_OPEN_DELTA", "ROTATION_PROOF",
] as const;
export type FinancialCutoverBlockerCode = (typeof FINANCIAL_CUTOVER_BLOCKER_CODES)[number];

/** Valor publicado no lugar de um dado que a entrada não provou. Só existe em relatório bloqueado. */
export const FINANCIAL_CUTOVER_UNPROVEN = "unproven";
const unproven = z.literal(FINANCIAL_CUTOVER_UNPROVEN);
const publicState = z.enum(["ready", "blocked"]);

export const financialCutoverPublicReportSchema = z.object({
  version: z.literal(FINANCIAL_CUTOVER_CONTRACT_VERSION),
  head: gitHead.or(unproven),
  sourceSnapshotSha256: sha256.or(unproven),
  manifestSha256: sha256.or(unproven),
  publicRunId: financialCutoverContextSchema.shape.publicRunId,
  utcAt: instant.or(unproven),
  mode: FINANCIAL_CUTOVER_EVIDENCE_SECTIONS.mode.or(unproven),
  states: z.object({
    reconciliation: publicState, destinations: publicState, money: publicState, holds: publicState, acceptances: publicState,
    gateway: publicState, screens: publicState, prints: publicState, rehearsals: publicState,
  } satisfies Record<FinancialCutoverState, typeof publicState>).strict(),
  overall: publicState,
  blockers: z.array(z.enum(FINANCIAL_CUTOVER_BLOCKER_CODES)),
  notices: z.array(z.literal("CUTOVER_MEDIA_PROVISIONAL")),
  counts: z.object({ acceptances: count, screens: count, prints: count }).strict(),
  rehearsalSeconds: z.array(z.object({ restore: z.number().finite(), postOpen: z.number().finite() }).strict()),
  /** `null` quando a sonda não foi provada: nunca publicar zero no lugar de ausência. */
  oldGatewayCalls: count.nullable(),
  credentialRemoved: z.boolean(),
  sourceRawDataPublished: z.literal(false),
  mechanismApproved: z.literal(true),
}).strict();

export type FinancialCutoverPublicReport = z.infer<typeof financialCutoverPublicReportSchema>;
export type FinancialCutoverPublicReportKey = keyof FinancialCutoverPublicReport;

/**
 * Chave de primeiro nível permitida no DTO público. Qualquer chave fora desta lista bloqueia a
 * publicação; o validador final recusa chave proibida (ex.: `tenantId`, `path`, `rawSource`).
 */
export const FINANCIAL_CUTOVER_PUBLIC_REPORT_KEYS = Object.freeze(
  Object.keys(financialCutoverPublicReportSchema.shape) as FinancialCutoverPublicReportKey[],
);

export const FINANCIAL_CUTOVER_EVIDENCE_VERSION = M04_FINANCIAL_REPORT_CONTRACT.version;

/** Molde do contrato do produtor: a catraca confere o relatório que o motor já emitiu, não inventa dinheiro. */
export type FinancialCutoverReconciledReport = LegacyReconciliationReport;
