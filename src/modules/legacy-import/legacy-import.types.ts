import type { M03ArchiveInput, M03WorkInput } from "./importers/m03.import.js";
import type { M06ArchiveInput, M06ArchiveCounters } from "./importers/m06.import.js";
import type { HistoricalRecord, LegacyImportBatch, LegacyRecordMap } from "@prisma/client";

import type { PersistLegacyDictionaryEntry } from "./dictionaries/index.js";
import type { LegacyImportIssueDraft } from "./legacy-import-issues.types.js";
import type { M05ArchiveInput, M05ArchiveCounters } from "./importers/m05.import.js";
import type { M04ArchiveInput, M04ArchiveCheckpoint, M04ArchiveProjectionInput, M04ProveSource } from "./importers/m04.import.js";
import type { LegacyM05PresentationCounters } from "./importers/m05.presentations.js";
import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import type { M01ProjectionStep } from "./importers/m01-projection.js";
import type { ApplyLegacyM08PeopleInput, ApplyLegacyM08PeopleResult, ApplyLegacyM08ProcessLinksResult } from "./importers/m08.import.js";
import type { LegacyImportIssueCode } from "./legacy-import-issues.types.js";
import type { M01StatusEntry } from "./contracts/m01-load-contract.js";
import type { LegacyGeographyCounters, LegacyGeographyProjection } from "./importers/geographic.js";

export const LEGACY_IMPORT_SCOPES = [
  "organization",
  "people",
  "yard",
  "billing",
  "finance",
  "fiscal",
  "inspection",
  "media",
  "archive",
] as const;
export type LegacyImportScope = (typeof LEGACY_IMPORT_SCOPES)[number];

export const LEGACY_IMPORT_STATES = ["planned", "running", "paused", "done", "failed", "rolled_back"] as const;
export type LegacyImportState = (typeof LEGACY_IMPORT_STATES)[number];

export const LEGACY_MAP_RELATIONS = ["1:1", "1:N"] as const;
export type LegacyMapRelation = (typeof LEGACY_MAP_RELATIONS)[number];

export type LegacyM04ProjectionInput = Omit<
  M04ArchiveInput,
  "sourceSystem" | "importBatchId" | "actorUserId" | "sourceOrganizationMap"
> & {
  /** Contagem do extrator por fonte M04, inclusive as fontes vazias. */
  readonly manifest: Readonly<Record<string, number>>;
  /** Capacidade interna da fatia B. Lotes de acervo A não habilitam cadastro. */
  readonly financialInstitutions?: true;
  /** Habilita centro_custo, historico e origem_conta no executor cadastral M04. */
  readonly financialClassifications?: true;
  /** Habilita bancos, pessoas e auto_socorro com prova de origem no executor M04. */
  readonly financialAccountsAndParties?: true;
  readonly financialMoney?: true;
  /** Solicita a conferência técnica junto do fechamento do lote. */
  readonly reconciliation?: true;
};

export type LegacyImportBatchIdentity = {
  readonly sourceSnapshot: string;
  readonly extractorVersion: string;
  readonly transformerVersion: string;
  readonly dictionaryVersion: string;
  readonly scope: LegacyImportScope;
};

/** B-GRV-IDEMPOTENCIA D3 — dono da lease: identidade propagada explicitamente (nunca global).
 * `ownerToken` nasce de `randomUUID()` no servidor; `generation` sobe a cada retomada do mesmo lote. */
export type LegacyImportLeaseIdentity = {
  readonly batchId: string;
  readonly ownerToken: string;
  readonly generation: bigint;
};

export type LegacyCutoverUserInput =
  import("./legacy-user-reconciliation-prisma.repository.js").PersistLegacyUserDecisionInput & {
    readonly yardIds: readonly string[];
  };

export type LegacyCutoverUserOutcome = {
  readonly kind: "entered" | "held" | "archived";
  readonly reason: string;
};

export type LegacyImportYardSelectionCheckpoint = {
  readonly sourceSystem: string;
  readonly organizationMapDigest: string;
  readonly tables: readonly string[];
  readonly userProjectionDigest?: string;
};

type LegacyM02InspectionManifest = import("./importers/m02.js").LegacyM02InspectionManifest;

export type CreateLegacyImportBatchInput = LegacyImportBatchIdentity & {
  /** `patios.pa_id` do recorte. Ausente ou nulo identifica um lote sem recorte. */
  readonly targetYardLegacyId?: string | null;
  /** Ordem efetiva do recorte, gravada junto com a identidade antes de processar tabelas. */
  readonly yardSelection?: LegacyImportYardSelectionCheckpoint;
  readonly m04Checkpoint?: M04ArchiveCheckpoint;
  readonly m02SnapshotDate?: string;
  readonly m02MediaManifestDigest?: string;
  readonly m02InspectionManifest?: LegacyM02InspectionManifest;
  readonly operatorId?: string | null;
  readonly actorUserId?: string | null;
  /** Versão aprovada do de-para empresa antiga → filial (D-M02-7). */
  readonly sourceOrganizationMapVersion?: string | null;
};

export type LegacyImportCounters = {
  readonly rowsRead: bigint;
  readonly rowsWritten: bigint;
  readonly rowsHeld: bigint;
  readonly rowsSkippedStructureOnly: bigint;
};

export type LegacyM08Checkpoint = {
  readonly total: number;
  readonly written: number;
  readonly held: number;
  readonly skipped: number;
  readonly links: number;
  readonly buyerAuctionExited?: number;
};

export function readM08Checkpoint(checkpoint: unknown): LegacyM08Checkpoint | undefined {
  if (!checkpoint || typeof checkpoint !== "object" || !("m08" in checkpoint)) return undefined;
  return checkpoint.m08 as LegacyM08Checkpoint | undefined;
}

export function m08CounterDelta(
  m08Result: LegacyM08Checkpoint,
  previousM08: LegacyM08Checkpoint | undefined,
): LegacyImportCounters {
  return {
    rowsRead: BigInt(m08Result.total - (previousM08?.total ?? 0)),
    rowsWritten: BigInt(m08Result.written - (previousM08?.written ?? 0)),
    rowsHeld: BigInt(m08Result.held - (previousM08?.held ?? 0)),
    rowsSkippedStructureOnly: BigInt(m08Result.skipped - (previousM08?.skipped ?? 0)),
  };
}

export type ResumeLegacyImportBatchInput = LegacyImportBatchIdentity & {
  readonly checkpoint: Readonly<Record<string, unknown>>;
  readonly counters: LegacyImportCounters;
  readonly state: Extract<LegacyImportState, "running" | "paused" | "done" | "failed">;
  readonly m08LinkPassRan?: boolean;
  readonly actorUserId?: string | null;
  readonly finishedAt?: Date | null;
  readonly m04Reconciliation?: M04ArchiveProjectionInput;
};

export type PutLegacyRecordMapInput = {
  readonly sourceSystem: string;
  readonly sourceTable: string;
  /** Preservada exatamente como recebida; a busca usa a coluna auxiliar normalizada, nunca a identidade. */
  readonly sourceKey: string;
  readonly targetModel: string;
  readonly targetId: string;
  readonly relationType: LegacyMapRelation;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
};

export type LegacyHistoricalRecordInput = {
  readonly sourceSystem: string;
  readonly sourceTable: string;
  readonly sourceKey: string;
  readonly recordClass: "historical" | "structure_only" | "test";
  /**
   * `historical`: período encerrado no sistema antigo. `undetermined`: a data de negócio é impossível
   * (D-M14-03): fica nula, o original segue no payload e a linha conta como pendência (`rows_held`).
   */
  readonly periodState: "historical" | "open" | "closed" | "undetermined";
  /** Filial dentro da organização do lote (D-M02-7); o banco exige que pertença à mesma organização. */
  readonly branchId?: string | null;
  readonly businessDate: Date | null;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly payloadSchemaVersion: string;
  readonly integritySha256: string;
  readonly attachments: readonly {
    readonly sourceColumn: string;
    readonly kind: "legacy_base64";
    readonly status: "pending_ingestion";
  }[];
  /**
   * Destino `record_map` do censo: cada valor de coluna de correspondência vira uma linha de
   * `LegacyRecordMap` (origem `<tabela>.<coluna>` + valor exato) apontando para o `HistoricalRecord`.
   */
  readonly recordMaps: readonly LegacyHistoricalRecordMapInput[];
};

export type LegacyHistoricalRecordMapInput = {
  readonly sourceTable: string;
  readonly sourceKey: string;
  readonly relationType: LegacyMapRelation;
};

export const LEGACY_HISTORICAL_RECORD_TARGET_MODEL = "HistoricalRecord";

export type CommitLegacyImportTableInput = LegacyImportBatchIdentity & {
  readonly batchId: string;
  readonly table: string;
  readonly nextTableIndex: number;
  readonly m05PresentationDigest?: string;
  readonly records: readonly LegacyHistoricalRecordInput[];
  readonly issues: readonly LegacyImportIssueDraft[];
  readonly counters: LegacyImportCounters;
  readonly actorUserId?: string | null;
};

export type LegacyDepartmentProjectionCounters = {
  readonly total: number;
  readonly created: number;
  readonly existing: number;
  readonly held: number;
};

export type ProjectLegacyDepartmentTeamsInput = {
  readonly sourceSystem: string;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
  readonly departmentRows: readonly Readonly<Record<string, unknown>>[];
  readonly userRows: readonly Readonly<Record<string, unknown>>[];
};

export type ProjectLegacyYardsInput = import("./importers/yard-creation.js").LegacyYardCreationInput & {
  readonly sourceSystem: string;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
};

export type ProjectLegacyBranchesInput = {
  readonly sourceSystem: string;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
  readonly sectorRows: readonly Readonly<Record<string, unknown>>[];
  readonly uopRows: readonly Readonly<Record<string, unknown>>[];
};

export type ProjectLegacyTermTemplatesInput = {
  readonly sourceSystem: string;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
  readonly sourceOrganizationMap: Readonly<Record<string, string>>;
  readonly patioRows: readonly Readonly<Record<string, unknown>>[];
};

export type ProjectLegacyGeographicCatalogInput = {
  readonly sourceSystem: string;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
  readonly projection: LegacyGeographyProjection;
};

/** B-LEG-M09-01 — fundação de remoção e prestadores (planner/executor em importers/m09*.ts). */
export type ProjectLegacyM09FoundationInput = {
  readonly sourceSystem: string;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
  readonly inventory: readonly { readonly itemId: string; readonly description: string; readonly usage: string }[];
  readonly authorityUnitRows?: {
    readonly sectorRows: readonly Readonly<Record<string, unknown>>[];
    readonly delegaciaRows: readonly Readonly<Record<string, unknown>>[];
    readonly uopRows: readonly Readonly<Record<string, unknown>>[];
  };
  readonly reboqueRows?: readonly Readonly<Record<string, unknown>>[];
  readonly veiculoAutorizadoRows?: readonly Readonly<Record<string, unknown>>[];
  readonly motoristaRows?: readonly Readonly<Record<string, unknown>>[];
  readonly autoridadeRows?: readonly Readonly<Record<string, unknown>>[];
  readonly atendimentoRows?: readonly Readonly<Record<string, unknown>>[];
  readonly veiculoRows?: readonly Readonly<Record<string, unknown>>[];
  readonly atendimentoSeguradoraRows?: readonly Readonly<Record<string, unknown>>[];
  readonly departamentoRows?: readonly Readonly<Record<string, unknown>>[];
  readonly userRows?: readonly Readonly<Record<string, unknown>>[];
  readonly sourceOrganizationMap?: Readonly<Record<string, string>>;
  /** B-CADASTROS-COMPLETOS (F7) — de-para motorista (mt_id) → id do pátio de lotação (ERPA), para a virada sem conta de usuário. */
  readonly towDriverYardMap?: Readonly<Record<string, string>>;
};

export type LegacyM09FoundationCounters = {
  readonly archived: number;
  readonly held: number;
  readonly callsHeldWithoutYard: number;
  readonly units: number;
  readonly providerVehicles: number;
  readonly authorizations: number;
  readonly towDrivers: number;
  readonly credentials: number;
  readonly removalCalls: number;
  readonly veiculoFields: number;
  readonly seguradoraArchived: number;
};

export type ProjectLegacyM02InspectionsInput = {
  readonly sourceSystem: string;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
  /** Data do original da virada (aaaa-mm-dd): teto de plausibilidade da régua do M01, nunca o relógio da máquina. */
  readonly snapshotDate: string;
  readonly requireProvenYard?: true;
  /** Entrada por tabela (E2.3-D2): só as 6 tabelas reais do catálogo; nenhuma coluna é adivinhada. */
  readonly tables: readonly {
    readonly name: string;
    readonly rows: readonly Readonly<Record<string, unknown>>[];
  }[];
};

export type LegacyM02InspectionCounters = {
  readonly total: number;
  readonly projected: number;
  readonly held: number;
  /** Vistorias de veículo excluído no sistema antigo: ficam no arquivo, sem processo e sem pendência. */
  readonly excluded: number;
};

/** O que existe preso a um veículo excluído no sistema antigo. Os três primeiros são dinheiro. */
export const M01_EXCLUDED_SIGNALS = ["dinheiro_recebido", "cobranca_aberta", "item_travado", "foto_ou_vistoria"] as const;
export type M01ExcludedSignal = (typeof M01_EXCLUDED_SIGNALS)[number];

export type LegacyM01ProjectionSource = {
  readonly statusMap: ReadonlyMap<string, M01StatusEntry>;
  readonly yardMap: ReadonlyMap<string, string>;
  readonly testYardKeys: ReadonlySet<string>;
  readonly branchMap: ReadonlyMap<string, string>;
  readonly profileByYardMap: ReadonlyMap<string, string>;
  readonly originAuthorityMap: ReadonlyMap<string, string>;
  /**
   * Levantamento obrigatório do que há preso a cada veículo excluído (`collectM01ExcludedSignals`): uma entrada por
   * excluído, vazia quando não há nada. Sem o mapa, ou com excluído fora dele, a carga recusa antes de escrever.
   */
  readonly excludedSignals: ReadonlyMap<string, readonly M01ExcludedSignal[]>;
};

export type LegacyM08PeopleSource = Pick<ApplyLegacyM08PeopleInput, "inventory" | "rows">;

export type ProjectLegacyM08PeopleInput = LegacyM08PeopleSource &
  Pick<ApplyLegacyM08PeopleInput, "sourceSystem" | "importBatchId" | "sourceOrganizationMap"> & {
    readonly actor: AuthenticatedActor;
  };

export type LegacyM01LinkPlan = {
  readonly sourceSnapshot: string;
  readonly steps: readonly M01ProjectionStep[];
  readonly holds: ReadonlyMap<string, { readonly issueCode: LegacyImportIssueCode; readonly reason: string }>;
};

export type ProjectLegacyM01ProcessesInput = LegacyM01ProjectionSource & {
  readonly sourceSystem: string;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
  readonly cutoverDate: string;
};

export type LegacyM01ProjectionCounters = {
  readonly total: number;
  readonly projected: number;
  readonly held: number;
  /** Processo que ESTE MESMO lote já tinha criado (retomada depois de queda): nem recriado, nem pendência. */
  readonly alreadyLoaded: number;
  /** Excluídos no sistema antigo: só arquivo. total = projected + held + alreadyLoaded + excluded. */
  readonly excluded: number;
  readonly pendingByReason: Readonly<Record<string, number>>;
  readonly excludedByReason: Readonly<Record<string, number>>;
  /** Avisos à parte da soma: o registro teve destino e mesmo assim alguém precisa olhar. */
  readonly noticesByReason: Readonly<Record<string, number>>;
};

/**
 * B-LEG-M05-08b — projeção do acervo M14 já arquivado (veiculos_apresentar). A entrada NÃO carrega linhas:
 * o target interno do runner lê o HistoricalRecord do lote na mesma transação (A14.2/E15).
 */
export type ProjectLegacyM05PresentationsInput = {
  readonly sourceSystem: string;
  readonly importBatchId: string;
  /** Identidades da tabela no manifesto atual, inclusive quando o M14 reutilizou um arquivo anterior. */
  readonly sourceRecords: readonly Pick<LegacyHistoricalRecordInput, "sourceKey" | "integritySha256">[];
  readonly actorUserId?: string | null;
  /** Padrão true: grava a reconciliação da projeção (dimensão counts) na mesma transação. */
  readonly saveReconciliation?: boolean;
};

export interface LegacyImportRepository {
  createBatch(tenantId: string, input: CreateLegacyImportBatchInput): Promise<LegacyImportBatch>;
  /** B-GRV-IDEMPOTENCIA D2 — lote novo + lease na mesma transação (marca `running`). */
  createBatchAndAcquireLease?(
    tenantId: string,
    input: CreateLegacyImportBatchInput,
  ): Promise<{ readonly batch: LegacyImportBatch; readonly lease: LegacyImportLeaseIdentity }>;
  /** D2 — toma a lease de um lote existente: mesmo lote expirado gera geração+1; outro lote/lease viva recusa. */
  acquireLeaseForBatch?(
    tenantId: string, batchId: string, tariffIdentity?: string | null, m02InspectionManifest?: LegacyM02InspectionManifest,
  ): Promise<LegacyImportLeaseIdentity>;
  findBatch(tenantId: string, batchId: string): Promise<LegacyImportBatch | null>;
  resumeBatch(tenantId: string, batchId: string, input: ResumeLegacyImportBatchInput, lease?: LegacyImportLeaseIdentity): Promise<LegacyImportBatch>;
  /** D3 — renova o prazo do dono vigente e não expirado; zero linhas = lease perdida. */
  heartbeatLegacyImportLease?(tenantId: string, lease: LegacyImportLeaseIdentity): Promise<void>;
  /** D4 — sucesso: grava `done` e apaga a lease condicionalmente ao dono, na mesma transação. */
  finishBatchAndReleaseLease?(
    tenantId: string,
    batchId: string,
    input: ResumeLegacyImportBatchInput,
    lease: LegacyImportLeaseIdentity,
  ): Promise<LegacyImportBatch>;
  /** D4 — erro tratado: grava `failed` (só se o fence ainda valer) e apaga a lease condicionalmente. */
  failBatchAndReleaseLease?(
    tenantId: string,
    batchId: string,
    lease: LegacyImportLeaseIdentity,
  ): Promise<LegacyImportBatch>;
  putRecordMap(tenantId: string, input: PutLegacyRecordMapInput): Promise<LegacyRecordMap>;
  persistDictionaryEntry(
    tenantId: string,
    importBatchId: string,
    input: PersistLegacyDictionaryEntry,
  ): Promise<void>;
  listRecordMapsBySource(
    tenantId: string,
    sourceSystem: string,
    sourceTable: string,
    sourceKey: string,
  ): Promise<readonly LegacyRecordMap[]>;
  countOpenBlockingIssues(tenantId: string, batchId: string, sourceSnapshot?: string): Promise<number>;
  countOpenM04BlockingHolds?(tenantId: string): Promise<number>;
  /** Lê o acervo e as esperas confirmados para fechar um lote recortado, inclusive na retomada. */
  readYardArchiveOutcomes?(
    tenantId: string,
    batchId: string,
    sourceSystem: string,
    selection: readonly import("./legacy-import-issues.service.js").LegacyImportSelectionByType[],
  ): Promise<readonly import("./legacy-import-issues.service.js").LegacyImportRowOutcome[]>;
  readBatchIssueSummary?(tenantId: string, batchId: string, buyerAuctionExited?: number):
    Promise<ReturnType<typeof import("./legacy-import-issues.service.js").summarizeLegacyBatchIssues>>;
  commitTable(
    tenantId: string,
    input: CommitLegacyImportTableInput,
    lease?: LegacyImportLeaseIdentity,
  ): Promise<{ readonly batch: LegacyImportBatch; readonly records: readonly HistoricalRecord[] }>;
  /** Projeção vertical opcional; o repositório Prisma a implementa no caminho real. */
  projectDepartmentTeams?(tenantId: string, input: ProjectLegacyDepartmentTeamsInput, lease?: LegacyImportLeaseIdentity): Promise<LegacyDepartmentProjectionCounters>;
  /** Projeta setor/UOP em Branch; dependências sem de-para permanecem no acervo/área de espera. */
  projectBranches?(tenantId: string, input: ProjectLegacyBranchesInput, lease?: LegacyImportLeaseIdentity): Promise<void>;
  /** B-LEG-IMPRESSOS-F2d — modelo do termo da empresa antiga 2; só sobe do comum para o da PRF, nunca rebaixa. */
  projectTermTemplates?(tenantId: string, input: ProjectLegacyTermTemplatesInput, lease?: LegacyImportLeaseIdentity): Promise<void>;
  /** Persiste pátios e esperas depois do acervo, devolvendo o destino (ou espera) por chave de origem. */
  previewYards?(
    tenantId: string,
    input: Omit<ProjectLegacyYardsInput, "importBatchId">,
  ): Promise<{
    readonly destinations: ReadonlyMap<string, string | null>;
    readonly summary: import("./importers/yard-creation.js").LegacyYardCreationPreview;
  }>;
  projectYards?(
    tenantId: string,
    input: ProjectLegacyYardsInput,
    lease: LegacyImportLeaseIdentity,
  ): Promise<ReadonlyMap<string, string | null>>;
  /** Consulta os desfechos dos usuários pela ordem recebida, sem gravar. */
  previewCutoverUsers?(
    tenantId: string,
    rows: readonly Omit<LegacyCutoverUserInput, "importBatchId">[],
    batchId?: string,
  ): Promise<readonly LegacyCutoverUserOutcome[]>;
  /** Aplica o desfecho F10d com a mesma lease da carga e devolve o que de fato foi persistido. */
  persistCutoverUser?(
    tenantId: string,
    input: LegacyCutoverUserInput,
    lease: LegacyImportLeaseIdentity,
  ): Promise<LegacyCutoverUserOutcome>;
  /** B-LEG-M12-01b — catálogo, acervo, mapas e issues na mesma transação tenant-scoped. */
  projectGeographicCatalog?(
    tenantId: string,
    input: ProjectLegacyGeographicCatalogInput,
    lease?: LegacyImportLeaseIdentity,
  ): Promise<LegacyGeographyCounters>;
  /** B-LEG-M09-01 — fundação de remoção: unidades, reboques, motoristas, credenciais e chamados. */
  projectM09Foundation?(tenantId: string, input: ProjectLegacyM09FoundationInput, lease?: LegacyImportLeaseIdentity): Promise<LegacyM09FoundationCounters>;
  /** Acervo histórico M06 adicional ao manifesto fechado M14. */
  projectM06Archive?(tenantId: string, input: M06ArchiveInput, lease?: LegacyImportLeaseIdentity): Promise<M06ArchiveCounters>;
  readonly m06Reconciliation?: Pick<import("./reconciliation.service.js").LegacyReconciliationService, "generate" | "confirmVersions">;
  /** Acervo M05 adicional ao manifesto fechado M14; nunca cria regra de pagamento. */
  projectM03Archive?(tenantId: string, input: M03ArchiveInput, lease?: LegacyImportLeaseIdentity): Promise<LegacyImportBatch>;
  projectM03Work?(tenantId: string, input: M03WorkInput, lease?: LegacyImportLeaseIdentity): Promise<LegacyImportBatch>;
  projectM05Archive?(tenantId: string, input: M05ArchiveInput, lease?: LegacyImportLeaseIdentity): Promise<M05ArchiveCounters>;
  repairM05YardLinks?(input: import("./importers/m05-yard-link.js").M05YardLinkRepair): Promise<{ scanned: number; unresolved: number }>;
  /** B-LEG-M04-08 F1 — acervo financeiro privado `m04fin__*` + espera de linha sem referência mínima. Não grava dinheiro. */
  readonly m04ProveSource?: M04ProveSource;
  projectM04Archive?(tenantId: string, input: M04ArchiveProjectionInput, lease: LegacyImportLeaseIdentity): Promise<LegacyImportBatch>;
  projectM04Batch?(tenantId: string, input: M04ArchiveProjectionInput, lease: LegacyImportLeaseIdentity): Promise<LegacyImportBatch>;
  /** B-LEG-M05-08b — apresentações antigas: obrigação, mapa 1:1, espera e reconciliação numa transação; replay idêntico grava zero. */
  projectM05Presentations?(tenantId: string, input: ProjectLegacyM05PresentationsInput, lease?: LegacyImportLeaseIdentity): Promise<LegacyM05PresentationCounters>;
  /** Resumo financeiro F6, sempre sob a organização e o lote da execução. */
  projectM03ConferenceEvidence?(tenantId: string, input: import("./importers/m03-conference-evidence.import.js").M03ConferenceProjectionInput, lease?: LegacyImportLeaseIdentity): Promise<void>;
  /** B-LEG-M14-PROJETOR-M01 — projeta o acervo veiculos@2 em processos genesis. */
  projectM08People?(tenantId: string, input: ProjectLegacyM08PeopleInput, lease: LegacyImportLeaseIdentity): Promise<ApplyLegacyM08PeopleResult>;
  projectM01Processes?(
    tenantId: string, input: ProjectLegacyM01ProcessesInput, lease: LegacyImportLeaseIdentity,
    onLinkPlan?: (plan: LegacyM01LinkPlan) => void,
  ): Promise<LegacyM01ProjectionCounters>;
  linkM08ProcessRoles?(
    tenantId: string, input: ProjectLegacyM08PeopleInput & { readonly plan: LegacyM01LinkPlan }, lease: LegacyImportLeaseIdentity,
  ): Promise<ApplyLegacyM08ProcessLinksResult>;
  /** Lê módulos sem alterá-los; a guarda M01 exige somente patios. */
  readTenantModules?(tenantId: string): Promise<readonly string[]>;
  /** B-LEG-M02-15a — projetor de vistorias históricas: planeja e grava ChecklistRun + LegacyInspectionMap em transação única. */
  projectM02Media?(
    tenantId: string,
    input: import("./importers/m02-media.import.js").ApplyLegacyM02MediaInput,
    lease?: LegacyImportLeaseIdentity,
  ): Promise<import("./importers/m02-media.js").LegacyM02MediaCounters>;
  projectM02Inspections?(tenantId: string, input: ProjectLegacyM02InspectionsInput, lease?: LegacyImportLeaseIdentity): Promise<LegacyM02InspectionCounters>;
  /** Devolve, dentre `branchIds`, só as filiais da organização `tenantId` (RLS + filtro explícito), com tipo e situação. */
  listTenantBranches(
    tenantId: string,
    branchIds: readonly string[],
  ): Promise<readonly { readonly id: string; readonly kind: string; readonly status: string }[]>;
  /** Filial à qual a carga da organização já está vinculada, ou null antes da primeira gravação. */
  readLegacyImportBranchBinding(tenantId: string): Promise<string | null>;
  /** Chave antiga do pátio → pátio do ERP e a filial dele, só da organização do lote. */
  readLegacyYardBranchLinks?(
    tenantId: string,
    sourceSystem: string,
  ): Promise<ReadonlyMap<string, { readonly yardId: string; readonly branchId: string | null }>>;
  listRecordMapsByNormalizedSource(
    tenantId: string,
    sourceSystem: string,
    sourceTable: string,
    searchKey: string,
  ): Promise<readonly LegacyRecordMap[]>;
}
export class LegacyImportError extends Error {
  constructor(
    readonly code:
      | "invalid_legacy_import_input"
      | "legacy_import_batch_not_found"
      | "legacy_import_checkpoint_identity_mismatch"
      | "legacy_m02_reconciliation_mismatch"
      | "legacy_import_decision_required",
    readonly reason: string,
  ) {
    super(`${code}: ${reason}`);
    this.name = "LegacyImportError";
  }
}
