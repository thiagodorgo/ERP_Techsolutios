import { LEGACY_CARD_POLICY, screenLegacyImportInput } from "./card-sanitizer.js";
import type { LegacyImportBatch } from "@prisma/client";
import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import { compileLegacyM08ColumnPlan, LEGACY_M08_TABLES } from "./importers/m08.js";
import { partitionRowsByOrganization } from "./importers/m08.import.js";
import { createHash } from "node:crypto";
import {
  assertM03TariffSnapshot, composeM03Archive, composeM03CatalogWork, composeM03TariffWork, m03Cursor, m03SourceKey,
  m03WorkCheckpointOf, type M03ArchiveCheckpoint, type M03ArchiveSource, type M03CatalogCriteria, type M03TariffCriteria,
} from "./importers/m03.import.js";
import { M03_ARCHIVE_FINANCIAL_SOURCES } from "./importers/m03.js";
import { assertM04Manifest, m04CheckpointOf, prepareM04Archive, type M04ArchiveProjectionInput } from "./importers/m04.import.js";
import { LEGACY_M05_PRESENTATION_SOURCE_TABLE } from "./importers/m05.presentations.js";

import type { LegacyColumnPlan } from "./legacy-column-plan.js";
import { normalizeModuleKeys } from "../platform/platform-modules.service.js";
import {
  LegacyImportCountMismatchError, legacyIssueKeyRef, reconcileLegacyImportCounters, reconcileLegacyImportCountsByType,
  type LegacyImportRowOutcome,
} from "./legacy-import-issues.service.js";
import { m08CounterDelta, readM08Checkpoint } from "./legacy-import.types.js";
import type {
  CreateLegacyImportBatchInput,
  LegacyImportBatchIdentity,
  LegacyImportCounters,
  LegacyDepartmentProjectionCounters,
  LegacyImportLeaseIdentity,
  LegacyM01ProjectionCounters,
  LegacyM01LinkPlan,
  LegacyM08PeopleSource,
  LegacyM04ProjectionInput,
  LegacyImportRepository,
  LegacyCutoverUserOutcome,
  LegacyM02InspectionCounters,
} from "./legacy-import.types.js";
import { LEGACY_IMPORT_HEARTBEAT_SECONDS, startLegacyImportLeaseHeartbeat } from "./legacy-import-lease.js";
import {
  LEGACY_M10_RECONCILIATION_TABLE,
  toLegacyM10ReconciliationSnapshot,
  transformLegacyM10PaymentsFiscal,
  type LegacyM10ProjectionCounters,
  type LegacyM10Source,
} from "./importers/m10.import.js";
import { reconcileLegacySnapshot } from "./reconciliation.engine.js";
import { inspectM05PayoutSummary } from "./reconciliation.service.js";
import {
  LEGACY_COMBINED_RECONCILIATION_VERSIONS,
  LEGACY_RECONCILIATION_M06_VERSION,
  type LegacyReconciliationSnapshot,
} from "./reconciliation.types.js";
import { transformLegacyRow, type LegacySourceRow } from "./legacy-row.transformer.js";
import type { LegacyGeographyCounters, LegacyGeographyProjection } from "./importers/geographic.js";
import { assertM01ExcludedSignals } from "./importers/m01-projection.js";
import { parseM01LegacyDate } from "./contracts/m01-load-contract.js";
import { legacyImportBatchIdentityMismatch, requireApprovedM01Projection } from "./legacy-import-approved-source.js";
import type { LegacyImportApprovedM01Projection } from "./legacy-import-approved-source.port.js";
import { assertAndClaimLegacyImportBranch } from "./legacy-import-branch-binding.js";
import { projectYardCreationPreview, type LegacyYardCreationInput } from "./importers/yard-creation.js";
import type { LegacyImportRunInput } from "./legacy-import-run-input.js";
import { assertLegacyImportYardChannels, prepareLegacyImportYardWork } from "./legacy-import-yard-input.js";
import {
  assertLegacyM02InspectionManifest, assertLegacyM02ProjectionInput, buildLegacyM02InspectionManifest,
  type LegacyM02InspectionManifest,
} from "./importers/m02.js";
import type { ApplyLegacyM02MediaInput } from "./importers/m02-media.import.js";
import { assertLegacyM02MediaPieces, type LegacyM02MediaCounters } from "./importers/m02-media.js";
import { positiveLegacyId, selectLegacyImportYardTables, type LegacyUserYardScopeEvidence } from "./legacy-import-yard-selection.js";
import { decideCutoverUser, reconcileLegacyUsers, type LegacyUserContext, type LegacyUserRow } from "./legacy-user-reconciliation.js";
import { resolveLegacyPermissionMapping, type LegacyProfileMap } from "./legacy-permission-mapping.js";

export type LegacyImportTableInput = {
  readonly name: string;
  readonly keyColumns: readonly string[];
  readonly businessDateColumn?: string;
  readonly cleanup?: {
    readonly testStatusColumn?: string;
    readonly testStatusValues?: readonly string[];
    readonly exitDateColumn?: string;
    readonly stateColumn?: string;
    readonly openStates?: readonly string[];
    readonly closedStates?: readonly string[];
    readonly ambiguousStates?: readonly string[];
  };
  readonly rows: readonly LegacySourceRow[];
};

export type RunLegacyImportInput = LegacyImportBatchIdentity & Pick<CreateLegacyImportBatchInput, "targetYardLegacyId"> & {
  readonly tenantId: string;
  readonly sourceSystem: string;
  readonly columns: readonly LegacyColumnPlan[];
  readonly tables: readonly LegacyImportTableInput[];
  /** Manifesto aprovado do bloco 01: nome da tabela → contagem de linhas esperada. */
  readonly manifest: Readonly<Record<string, number>>;
  readonly actorUserId?: string | null;
  readonly existingBatchId?: string;
  /** Versão aprovada do de-para empresa antiga → filial (D-M02-7). */
  readonly sourceOrganizationMapVersion?: string;
  /** De-para aprovado: código da empresa antiga → id da filial dentro da organização. */
  readonly sourceOrganizationMap?: Readonly<Record<string, string>>;
  /** Linhas do projector M12-09; ficam fora do manifesto fechado do acervo M14. */
  readonly departmentProjection?: {
    readonly departmentRows: readonly LegacySourceRow[];
    readonly userRows: readonly LegacySourceRow[];
  };
  /** Linhas do projector M12-04; a carga real só roda na virada. */
  readonly branchProjection?: {
    readonly sectorRows: readonly LegacySourceRow[];
    readonly uopRows: readonly LegacySourceRow[];
  };
  /** B-LEG-IMPRESSOS-F2d — linhas de `patios` (`pa_id`, `pa_empresa`) para o modelo do termo; exige o de-para aprovado. */
  readonly termTemplateProjection?: { readonly patioRows: readonly LegacySourceRow[] };
  /** B-LEG-M12-01b — projeção pura já planejada; nunca compartilha entrada com as tabelas genéricas. */
  readonly geographicProjection?: LegacyGeographyProjection;
  /** Critérios aprovados do snapshot. As linhas vêm da mesma lista de trabalho usada pelo acervo. */
  readonly yardProjection?: Pick<LegacyYardCreationInput, "criteriaByCompany">;
  /** Evidência aprovada da virada, com as linhas de usuários no snapshot de origem. */
  readonly userProjection?: Pick<LegacyUserYardScopeEvidence, "yardLegacyIdsBySector" | "chosenYardLegacyIdsByUser"> &
    Pick<LegacyUserContext, "cutoverAt" | "businessTimeZone"> & {
      readonly profileMap?: LegacyProfileMap;
      readonly activityByUser: ReadonlyMap<string, NonNullable<LegacyUserContext["activityEvidence"]>>;
    };
  /** B-LEG-M09-01 — fundação de remoção e prestadores; a carga real só roda na virada. */
  readonly m09Projection?: Omit<
    import("./legacy-import.types.js").ProjectLegacyM09FoundationInput,
    "sourceSystem" | "importBatchId" | "actorUserId" | "sourceOrganizationMap"
  >;
  readonly m06Projection?: Omit<import("./importers/m06.import.js").M06ArchiveInput, "sourceSystem" | "importBatchId" | "actorUserId" | "sourceOrganizationMap">;
  /** B-LEG-M05-05 F1: acervo adicional, fora do manifesto M14. */
  readonly m05Projection?: Omit<
    import("./importers/m05.import.js").M05ArchiveInput,
    "sourceSystem" | "importBatchId" | "actorUserId" | "sourceOrganizationMap"
  >;
  /** Seleciona o modo técnico M04, com manifesto e fontes próprios. */
  readonly m04Projection?: LegacyM04ProjectionInput;
  /**
   * B-LEG-M05-08b — projeta do acervo M14 JÁ arquivado (veiculos_apresentar); a entrada não carrega linhas.
   * Requer o arquivamento do lote (commitTable) e roda depois da projeção M01 (processos/liberações).
   */
  readonly m05PresentationsProjection?: {
    /** Padrão true: grava a reconciliação da projeção na mesma transação. */
    readonly saveReconciliation?: boolean;
  };
  /** Resumo financeiro F6: provas vêm do recibo físico das fontes. */
  readonly m03Projection?: M03ArchiveSource & {
    /** Critérios aprovados por chave física exata de itens_planilha. */
    readonly catalogCriteria?: ReadonlyMap<string, M03CatalogCriteria>;
    readonly tariffCriteria?: M03TariffCriteria;
  };
  readonly m03ConferenceProjection?: Omit<import("./importers/m03-conference-evidence.import.js").M03ConferenceProjectionInput, "sourceSystem" | "importBatchId" | "actorUserId">;
  /** B-LEG-M14-PROJETOR-M01 — de-paras aprovados; a data de corte vem somente da configuração. */
  readonly m01Projection?: import("./legacy-import.types.js").LegacyM01ProjectionSource | LegacyImportApprovedM01Projection;
  readonly m08People?: LegacyM08PeopleSource;
  /** B-LEG-M02-15a — projetor de vistorias históricas: entrada por tabela + data do original (E2.3-D2). */
  /** Data civil aprovada do snapshot que forneceu as tabelas da projeção M02. */
  readonly m02SnapshotDate?: string;
  readonly m02Media?: Omit<ApplyLegacyM02MediaInput, "sourceSystem" | "importBatchId" | "actorUserId" | "requireProvenYard">;
  readonly m02Projection?: {
    readonly snapshotDate: string;
    readonly tables: readonly {
      readonly name: string;
      readonly rows: readonly LegacySourceRow[];
    }[];
  };
  /** B-LEG-M10-06a — acervo de pagamentos + fiscais M10; fica fora do manifesto fechado do M14. */
  readonly m10Projection?: LegacyM10Source;
};

export class LegacyImportBatchRunner {
  /**
   * B-LEG-M14-14 (CA-04, Q1=A): a data da virada vem só da configuração (`env.LEGACY_M14_CUTOVER_DATE`, validada em
   * `src/config/env.ts`). Quem monta o runner entrega o leitor dela (`() => env.LEGACY_M14_CUTOVER_DATE`); o runner
   * não importa a configuração para o grafo do importador seguir sem alcançar cobrança/cofre (guarda do B-LEG-M14-05).
   * Sem leitor, a data é ausente e a carga do M01 recusa antes do lote — nunca relógio nem fallback.
   */
  constructor(
    private readonly repository: LegacyImportRepository,
    private readonly readCutoverDate: () => string | undefined = () => undefined,
  ) {}

  repairM05YardLinks(input: import("./importers/m05-yard-link.js").M05YardLinkRepair) {
    if (!this.repository.repairM05YardLinks) throw new Error("legacy_m05_yard_repair_target_missing");
    return this.repository.repairM05YardLinks(input);
  }

  preview(input: RunLegacyImportInput, selection: Pick<LegacyImportRunInput, "tables"> = {}) {
    return this.execute(input, undefined, selection, true);
  }

  run(
    input: RunLegacyImportInput,
    actor?: AuthenticatedActor,
    selection: Pick<LegacyImportRunInput, "tables"> = {},
  ): Promise<LegacyImportBatch> {
    return this.execute(input, actor, selection, false);
  }

  runM04WithRetention(
    input: RunLegacyImportInput,
    actor: AuthenticatedActor,
    selection: Pick<LegacyImportRunInput, "tables"> = {},
  ): Promise<LegacyImportBatch> {
    return this.execute(input, actor, selection, false, true);
  }

  private execute(
    input: RunLegacyImportInput, actor: AuthenticatedActor | undefined,
    selection: Pick<LegacyImportRunInput, "tables">, dryRun: true,
  ): Promise<Awaited<ReturnType<typeof previewYardRun>>>;
  private execute(
    input: RunLegacyImportInput, actor: AuthenticatedActor | undefined,
    selection: Pick<LegacyImportRunInput, "tables">, dryRun: false, retainMoneyConflict?: true,
  ): Promise<LegacyImportBatch>;
  private async execute(
    input: RunLegacyImportInput, actor: AuthenticatedActor | undefined,
    selection: Pick<LegacyImportRunInput, "tables">, dryRun: boolean, retainMoneyConflict?: true,
  ) {
    assertAuthorizedTenant(input.tenantId);
    const targetYardLegacyId = input.targetYardLegacyId;
    if (targetYardLegacyId == null && (dryRun || selection.tables !== undefined)) {
      throw new Error("legacy_import_yard_target_required");
    }
    if (targetYardLegacyId != null) assertLegacyImportYardChannels(input);
    if (input.m01Projection && !input.m08People) throw new Error("legacy_m08_required_for_m01");
    if (input.m08People) {
      if (!actor?.userId) throw new Error("legacy_m08_actor_required");
      if (actor.tenantId !== input.tenantId) throw new Error("legacy_m08_actor_tenant_mismatch");
      if (input.sourceSystem !== "patio_legacy") throw new Error("legacy_m08_source_invalid");
      compileLegacyM08ColumnPlan(input.m08People.inventory);
      for (const table of LEGACY_M08_TABLES) {
        for (const [code] of partitionRowsByOrganization(table, input.m08People.rows[table] ?? [])) {
          if (code && !Object.hasOwn(input.sourceOrganizationMap ?? {}, code)) {
            throw new Error("legacy_org_code_unmapped");
          }
        }
      }
      input = { ...input, actorUserId: actor.userId };
    }
    if (input.m04Projection?.financialMoney) {
      if (!actor?.userId || !actor.permissions.includes("platform:legacy-import:run")
        || !actor.roles.some((role) => role === "platform_admin" || role === "super_admin")) {
        throw new Error("legacy_m04_financial_operator_required");
      }
      input = { ...input, actorUserId: actor.userId };
    }
    const existing = input.existingBatchId ? await this.requireBatch(input.tenantId, input.existingBatchId) : undefined;
    if (existing && input.m08People && existing.operator_id !== actor?.userId) {
      throw new Error("legacy_m08_batch_actor_mismatch");
    }
    this.assertM04Preflight(input, existing);
    if (existing) assertResumeIdentity(existing, input);

    const work = targetYardLegacyId == null
      ? null
      : prepareLegacyImportYardWork(input, targetYardLegacyId, selection.tables, existing ?? null);
    const userTable = work && input.userProjection && work.input.tables.some(({ name }) => name === "usuarios")
      ? input.tables.find(({ name }) => name === "usuarios")
      : undefined;
    if (userTable && input.sourceSystem !== "patio_legacy") throw new Error("legacy_user_cutover_source_invalid");
    if (!dryRun && userTable?.rows.length && !this.repository.persistCutoverUser) {
      throw new Error("legacy_user_cutover_target_missing");
    }
    const workInput = work?.input ?? input;
    if (existing && checkpointFields(existing.checkpoint).m02SnapshotDate !== workInput.m02SnapshotDate) {
      throw new Error("legacy_import_checkpoint_identity_mismatch:m02_snapshot_date");
    }
    if (workInput.m02SnapshotDate !== undefined) {
      if (!workInput.m02Projection || workInput.m04Projection ||
          workInput.m02Projection.snapshotDate !== workInput.m02SnapshotDate) {
        throw new Error("legacy_m02_projection_input_ambiguous");
      }
      const date = parseM01LegacyDate(workInput.m02SnapshotDate, workInput.m02SnapshotDate);
      if (date.kind !== "valid" || date.civilDate !== workInput.m02SnapshotDate) {
        throw new Error("legacy_m02_snapshot_date_invalid");
      }
      if (!workInput.m02Media) throw new Error("legacy_m02_private_media_manifest_required");
      for (const table of workInput.m02Projection.tables) requireOrganizationMap(workInput, table);
    }
    const { m02Media: mediaSource, ...relationalInput } = workInput;
    const safeInput = screenLegacyImportInput({
      ...relationalInput,
      ...(relationalInput.m02SnapshotDate !== undefined && actor && { actorUserId: actor.userId }),
      tables: workInput.tables.map((table) => userTable?.name === table.name ? userTable : table),
    }, LEGACY_CARD_POLICY);
    const userProjectionDigest = userTable ? cutoverUserProjectionDigest(safeInput.userProjection!, userTable) : undefined;
    if (work && existing) {
      const saved = checkpointFields(checkpointFields(existing.checkpoint).yardSelection).userProjectionDigest;
      if (saved !== userProjectionDigest) throw new Error("legacy_import_checkpoint_identity_mismatch:user_projection");
    }
    const yardInput = getYardCreationInput(safeInput);
    const users = userTable && prepareLegacyUserSelection(safeInput, input.tables);
    const preparedArchive = work && prepareYardArchive(safeInput, userTable?.name);
    const archivePlan = preparedArchive && preparedArchive.filter(({ sourceTable }) => sourceTable !== "patios" || !yardInput);
    if (dryRun) {
      await assertAndClaimLegacyImportBranch(this.repository, safeInput.tenantId, safeInput.sourceOrganizationMap);
      return previewYardRun(this.repository, safeInput, yardInput, users, archivePlan!);
    }
    if (archivePlan?.some(({ rows }) => rows.length > 0) && !this.repository.readYardArchiveOutcomes) {
      throw new Error("legacy_import_yard_archive_reader_missing");
    }
    const m04 = safeInput.m04Projection && prepareM04Archive(
      safeInput.tenantId, safeInput.sourceSystem, safeInput, safeInput.m04Projection, this.repository.m04ProveSource!,
    );
    if (m04 && existing && m04CheckpointOf(existing.checkpoint)?.identity !== m04.initial.identity) {
      throw new Error("legacy_m04_checkpoint_identity_mismatch");
    }
    const presentationTables = safeInput.tables.filter(table => table.name === LEGACY_M05_PRESENTATION_SOURCE_TABLE);
    if (presentationTables.length > 1) throw new Error("legacy_m05_presentation_source_mismatch");
    if (!work && !safeInput.m04Projection) assertManifest(safeInput.columns, safeInput.tables, safeInput.manifest);
    if (safeInput.m02Projection) {
      assertLegacyM02ProjectionInput(safeInput.m02Projection);
      if (!this.repository.projectM02Inspections) throw new Error("legacy_m02_projector_unavailable");
    }
    const m02InspectionManifest = workInput.m02SnapshotDate !== undefined && workInput.m02Projection
      ? buildLegacyM02InspectionManifest(workInput.m02Projection.tables)
      : undefined;
    assertLegacyM02InspectionManifest(existing?.checkpoint, m02InspectionManifest);
    if (mediaSource) {
      if (!safeInput.m02SnapshotDate || !this.repository.projectM02Media) throw new Error("legacy_m02_media_target_unavailable");
      if (!Array.isArray(mediaSource.pieces) || typeof mediaSource.copy?.readPiece !== "function" ||
          typeof mediaSource.objects?.storeVerified !== "function") {
        throw new Error("legacy_m02_private_media_manifest_invalid");
      }
      assertLegacyM02MediaPieces(mediaSource.pieces);
    }
    const m02MediaManifestDigest = mediaSource && digestM02MediaManifest(mediaSource);
    if (existing && checkpointFields(existing.checkpoint).m02MediaManifestDigest !== m02MediaManifestDigest) {
      throw new Error("legacy_import_checkpoint_identity_mismatch:m02_media_manifest");
    }
    if (safeInput.yardProjection && safeInput.tables.some((table) => table.name === "patios" && table.rows.length)
      && !this.repository.projectYards) {
      throw new Error("legacy_yard_projector_missing");
    }
    assertGeographicProjectionChannel(safeInput);
    if (safeInput.m03Projection && !this.repository.projectM03Archive) throw new Error("legacy_m03_archive_target_missing");
    const m03 = prepareM03(safeInput);
    const tariffIdentity = m03?.tariffIdentity ?? null;
    assertM03TariffSnapshot(existing?.checkpoint, tariffIdentity);
    if (m03 && (m03.workRows.length || m03.tariff.rows.length) && !this.repository.projectM03Work) {
      throw new Error("legacy_m03_work_target_missing");
    }
    if (safeInput.geographicProjection && !this.repository.projectGeographicCatalog) {
      throw new Error("legacy_geographic_projector_missing");
    }
    const m06Projection = safeInput.m06Projection;
    const m06Reconciliation = m06Projection ? this.repository.m06Reconciliation : undefined;
    if (m06Projection && (!this.repository.projectM06Archive || !m06Reconciliation)) {
      throw new Error("legacy_m06_archive_target_missing");
    }
    const combinedReports = Boolean(
      m06Projection && safeInput.m05PresentationsProjection && safeInput.m05PresentationsProjection.saveReconciliation !== false,
    );
    const expectedReconciliationVersions = combinedReports
      ? LEGACY_COMBINED_RECONCILIATION_VERSIONS
      : undefined;
    const m06SourceDigest = m06Projection && digestM06Source(safeInput, m06Projection);
    assertM06ReportCheckpoint(existing?.checkpoint, m06SourceDigest, expectedReconciliationVersions);
    if (combinedReports && existing?.state === "done" && !checkpointFields(existing.checkpoint).expectedReconciliationVersions) {
      throw new Error("legacy_import_checkpoint_identity_mismatch:reconciliation_versions");
    }
    await assertAndClaimLegacyImportBranch(
      this.repository, safeInput.tenantId, safeInput.sourceOrganizationMap, safeInput.m01Projection?.branchMap);
    const cutoverDate = await this.assertM01Preconditions(safeInput);

    const createInput = {
      ...safeInput,
      m02MediaManifestDigest,
      m02InspectionManifest,
      ...(safeInput.m08People ? { operatorId: actor?.userId } : {}),
      ...(work ? { yardSelection: {
        ...work.checkpoint,
        ...(userProjectionDigest && { userProjectionDigest }),
      } } : {}),
      ...(m04 ? { m04Checkpoint: m04.initial } : {}),
    };
    let batch: LegacyImportBatch;
    let lease: LegacyImportLeaseIdentity | undefined;
    if (safeInput.existingBatchId) {
      lease = await this.acquireLeaseForBatch(
        safeInput.tenantId, safeInput.existingBatchId, tariffIdentity, m02InspectionManifest,
      );
      // Releia o checkpoint após a lease: outra execução pode ter avançado desde a conferência da identidade.
      batch = await this.requireBatch(safeInput.tenantId, safeInput.existingBatchId);
    } else if (this.repository.createBatchAndAcquireLease) {
      const acquired = await this.repository.createBatchAndAcquireLease(safeInput.tenantId, createInput);
      batch = acquired.batch;
      lease = acquired.lease;
    } else {
      batch = await this.repository.createBatch(safeInput.tenantId, createInput);
      lease = await this.acquireLeaseForBatch(safeInput.tenantId, batch.id);
    }

    const heartbeat = lease
      ? startLegacyImportLeaseHeartbeat(
          () => this.heartbeatLease(safeInput.tenantId, lease!),
          LEGACY_IMPORT_HEARTBEAT_SECONDS * 1000,
        )
      : null;

    let finished: LegacyImportBatch;
    try {
      if (m04 && safeInput.m04Projection) {
        if (!lease) throw new Error("legacy_m04_archive_lease_required");
        const project = safeInput.m04Projection.financialMoney ? this.repository.projectM04Batch : this.repository.projectM04Archive;
        const projection = {
          ...safeInput,
          ...safeInput.m04Projection,
          importBatchId: batch.id,
          prepared: m04,
          retainMoneyConflict,
        };
        const projected = await project!.call(this.repository, safeInput.tenantId, projection, lease);
        const counters = countersFromBatch(projected);
        reconcileLegacyImportCounters(counters);
        const blocked = projected.state !== "paused" &&
          await this.repository.countOpenM04BlockingHolds!(safeInput.tenantId) > 0;
        const state = blocked ? "failed" : projected.state === "paused" ? "paused" : "done";
        await heartbeat?.stop();
        const result = await this.finishBatch(safeInput.tenantId, projected.id, safeInput, {
          ...checkpointFields(projected.checkpoint), nextTableIndex: 0, complete: state === "done",
        }, counters, lease, state,
        safeInput.m04Projection.reconciliation ? projection : undefined);
        if (result.state === "failed") throw new Error("legacy_import_blocking_issues_open");
        return result;
      }
      assertM03TariffSnapshot(batch.checkpoint, tariffIdentity);
      const checkpoint = checkpointIndex(batch.checkpoint);
      const m06ReconciliationSnapshot = assertM06ReportCheckpoint(batch.checkpoint, m06SourceDigest, expectedReconciliationVersions);
      const presentations = safeInput.tables.findIndex(table => table.name === LEGACY_M05_PRESENTATION_SOURCE_TABLE);
      const saved = checkpointFields(batch.checkpoint).m05PresentationDigest;
      const archived = presentations >= 0 && presentations < checkpoint;
      if (safeInput.m05PresentationsProjection && (saved !== undefined || archived)) {
        if (!archived || saved !== presentationDigest(this.presentationSources(safeInput))) {
          throw new Error("legacy_m05_presentation_source_mismatch");
        }
      }
      let counters = countersFromBatch(batch);

      for (let tableIndex = checkpoint; tableIndex < safeInput.tables.length; tableIndex += 1) {
        const workTable = safeInput.tables[tableIndex]!;
        // A porta F10d arquiva e decide cada usuário depois da projeção de pátios.
        const table = userTable?.name === workTable.name ? { ...workTable, rows: [] } : workTable;
        requireOrganizationMap(safeInput, table);
        const columns = safeInput.columns.filter((column) => column.table === table.name);
        if (columns.length === 0) throw new Error(`legacy_table_plan_missing:${table.name}`);
        const sourceRows = m03 ? table.rows.filter((row) => !m03.includesCoreRow(table, row)) : table.rows;
        const transformed = preparedArchive?.find(({ sourceTable }) => sourceTable === table.name)?.transformed
          ?? transformImportRows(safeInput, table, columns, sourceRows);
        // Partição exata (B-LEG-M14-06 aceite 6: lidas = escritas + em espera + structure_only).
        // Pendência informativa preserva a linha nos totais; review/bloqueante conta em `rows_held`.
        const held = BigInt(transformed.filter((item) => item.issues.some((issue) => issue.severity !== "info")).length);
        counters = {
          rowsRead: counters.rowsRead + BigInt(sourceRows.length),
          rowsWritten: counters.rowsWritten + BigInt(transformed.length) - held,
          rowsHeld: counters.rowsHeld + held,
          rowsSkippedStructureOnly: counters.rowsSkippedStructureOnly,
        };
        const committed = await this.repository.commitTable(safeInput.tenantId, {
          ...safeInput,
          batchId: batch.id,
          table: table.name,
          nextTableIndex: tableIndex + 1,
          ...(tableIndex === presentations
            ? { m05PresentationDigest: presentationDigest(transformed.map(item => item.record)) }
            : {}),
          records: transformed.map((item) => item.record),
          issues: transformed.flatMap((item) => item.issues),
          counters,
        }, lease);
        batch = committed.batch;
      }

      if (m03) {
        let expected = m03CheckpointOf(batch.checkpoint);
        if (expected && expected.identity !== m03.identity) throw new Error("legacy_m03_snapshot_mismatch");
        const index = expected?.table ? m03.rows.findIndex(({ record }) => record.sourceTable === expected?.table
          && record.sourceKey === expected.lastKey) : -1;
        if (expected?.table && index < 0) throw new Error("legacy_m03_cursor_missing");
        let offset = index + 1;
        while (!expected?.complete) {
          const first = m03.rows[offset];
          let end = offset;
          while (end < m03.rows.length && end - offset < 100 && m03.rows[end]!.record.sourceTable === first?.record.sourceTable) end++;
          const page = m03.rows.slice(offset, end);
          batch = await this.repository.projectM03Archive!(safeInput.tenantId, {
            sourceSnapshot: safeInput.sourceSnapshot,
            extractorVersion: safeInput.extractorVersion,
            transformerVersion: safeInput.transformerVersion,
            dictionaryVersion: safeInput.dictionaryVersion,
            scope: safeInput.scope,
            sourceSystem: safeInput.sourceSystem,
            actorUserId: safeInput.actorUserId,
            importBatchId: batch.id, expected, page, identity: m03.identity, complete: end === m03.rows.length,
          }, lease);
          expected = m03CheckpointOf(batch.checkpoint);
          if (!expected) throw new Error("legacy_m03_checkpoint_missing");
          offset = end;
        }
        let work = m03WorkCheckpointOf(batch.checkpoint);
        if (work && work.identity !== m03.workIdentity) throw new Error("legacy_m03_work_snapshot_mismatch");
        const lastWork = work ? m03.workRows.findIndex(({ record }) => record.sourceKey === work?.lastKey) : -1;
        if (work && lastWork < 0 && !(work.complete && work.lastKey === "" && m03.workRows.length === 0)) {
          throw new Error("legacy_m03_work_cursor_missing");
        }
        for (let index = lastWork + 1; index < m03.workRows.length && !work?.complete; index++) {
          batch = await this.repository.projectM03Work!(safeInput.tenantId, {
            sourceSnapshot: safeInput.sourceSnapshot,
            extractorVersion: safeInput.extractorVersion,
            transformerVersion: safeInput.transformerVersion,
            dictionaryVersion: safeInput.dictionaryVersion,
            scope: safeInput.scope,
            sourceSystem: safeInput.sourceSystem,
            actorUserId: safeInput.actorUserId,
            importBatchId: batch.id,
            archiveIdentity: m03.identity,
            identity: m03.workIdentity,
            expected: work,
            row: m03.workRows[index]!,
            complete: index + 1 === m03.workRows.length,
          }, lease);
          work = m03WorkCheckpointOf(batch.checkpoint);
          if (!work) throw new Error("legacy_m03_work_checkpoint_missing");
        }
        counters = countersFromBatch(batch);
      } else if (m03CheckpointOf(batch.checkpoint)) {
        throw new Error("legacy_m03_input_required_on_resume");
      }

      const previousDepartments = departmentCheckpointOf(batch.checkpoint);
      const departmentResult = await this.projectDepartmentTeams(safeInput, batch.id, lease);
      if (departmentResult) {
        counters = {
          rowsRead: counters.rowsRead + BigInt(departmentResult.total - (previousDepartments?.total ?? 0)),
          rowsWritten: counters.rowsWritten + BigInt(
            departmentResult.created + departmentResult.existing -
              ((previousDepartments?.created ?? 0) + (previousDepartments?.existing ?? 0)),
          ),
          rowsHeld: counters.rowsHeld + BigInt(departmentResult.held - (previousDepartments?.held ?? 0)),
          rowsSkippedStructureOnly: counters.rowsSkippedStructureOnly,
        };
      }
      await this.projectBranches(safeInput, batch.id, lease);
      await this.projectTermTemplates(safeInput, batch.id, lease);
      const projectedYards = await this.projectYards(safeInput, safeInput.tables, batch.id, lease);
      const userOutcomes = userTable?.rows.length && users
        ? await persistLegacyUserOutcomes(this.repository, safeInput, users, projectedYards, batch.id, lease)
        : undefined;
      if (m03) {
        let work = m03WorkCheckpointOf(batch.checkpoint);
        const tariff = work?.tariff;
        const lastTariff = tariff ? m03.tariff.rows.findIndex(({ record }) => record.sourceKey === tariff.lastKey) : -1;
        if (tariff && lastTariff < 0) throw new Error("legacy_m03_tariff_cursor_missing");
        for (let index = lastTariff + 1; index < m03.tariff.rows.length && !work?.tariff?.complete; index++) {
          batch = await this.repository.projectM03Work!(safeInput.tenantId, {
            sourceSnapshot: safeInput.sourceSnapshot,
            extractorVersion: safeInput.extractorVersion,
            transformerVersion: safeInput.transformerVersion,
            dictionaryVersion: safeInput.dictionaryVersion,
            scope: safeInput.scope,
            sourceSystem: safeInput.sourceSystem,
            actorUserId: safeInput.actorUserId,
            importBatchId: batch.id,
            archiveIdentity: m03.identity,
            identity: m03.tariffIdentity,
            catalogIdentity: m03.workIdentity,
            expected: work,
            phase: "tariff",
            row: m03.tariff.rows[index]!,
            complete: index + 1 === m03.tariff.rows.length,
          }, lease);
          work = m03WorkCheckpointOf(batch.checkpoint);
          if (!work?.tariff) throw new Error("legacy_m03_tariff_checkpoint_missing");
        }
      }
      const previousGeographic = geographicCheckpointOf(batch.checkpoint);
      const geographicResult = await this.projectGeographicCatalog(safeInput, batch.id, lease);
      if (geographicResult) {
        counters = {
          rowsRead: counters.rowsRead + BigInt(geographicResult.total - (previousGeographic?.total ?? 0)),
          rowsWritten: counters.rowsWritten + BigInt(geographicResult.projected - (previousGeographic?.projected ?? 0)),
          rowsHeld: counters.rowsHeld + BigInt(geographicResult.held - (previousGeographic?.held ?? 0)),
          rowsSkippedStructureOnly:
            counters.rowsSkippedStructureOnly +
            BigInt(geographicResult.structureOnly - (previousGeographic?.structureOnly ?? 0)),
        };
      }
      await this.projectM09Foundation(safeInput, batch.id, lease, actor);
      await this.projectM05Archive(safeInput, batch.id, lease);
      let m06Snapshot: LegacyReconciliationSnapshot | undefined;
      if (m06Projection && this.repository.projectM06Archive) {
        const projected = await this.repository.projectM06Archive(safeInput.tenantId, {
          ...m06Projection,
          sourceSystem: safeInput.sourceSystem,
          importBatchId: batch.id,
          actorUserId: safeInput.actorUserId,
          sourceOrganizationMap: safeInput.sourceOrganizationMap,
        }, lease);
        if (m06ReconciliationSnapshot !== undefined) {
          m06Snapshot = m06ReconciliationSnapshot;
        } else {
          m06Snapshot = combinedReports
            ? { ...projected.reconciliation, reportVersion: LEGACY_RECONCILIATION_M06_VERSION }
            : projected.reconciliation;
          // O M01 pode criar correspondências usadas na classificação do M06. Guarde a primeira
          // classificação antes do M01 para que a retomada confirme o mesmo relatório imutável.
          batch = await this.requireBatch(safeInput.tenantId, batch.id);
          batch = await this.repository.resumeBatch(safeInput.tenantId, batch.id, {
            ...safeInput,
            checkpoint: {
              ...checkpointFields(batch.checkpoint),
              m06ReconciliationSnapshot: m06Snapshot,
              m06ReconciliationSourceDigest: m06SourceDigest,
              ...(expectedReconciliationVersions ? { expectedReconciliationVersions } : {}),
            },
            counters: countersFromBatch(batch),
            state: "running",
          }, lease);
        }
      }

      const previousM01 = m01CheckpointOf(batch.checkpoint);
      const previousM08 = readM08Checkpoint(batch.checkpoint);
      const m01Result = await this.projectM01Processes(safeInput, actor, batch.id, cutoverDate, lease);
      if (m01Result) {
        counters = {
          rowsRead: counters.rowsRead + BigInt(m01Result.total - (previousM01?.total ?? 0)),
          rowsWritten: counters.rowsWritten + BigInt(m01Accounted(m01Result) - (previousM01 ? m01Accounted(previousM01) : 0)),
          rowsHeld: counters.rowsHeld + BigInt(m01Result.held - (previousM01?.held ?? 0)),
          rowsSkippedStructureOnly: counters.rowsSkippedStructureOnly,
        };
        // O repositório confirma as duas passadas M08 sob a lease. Releia o checkpoint
        // persistido para preservar a confirmação e somar só a diferença desta execução.
        batch = await this.requireBatch(safeInput.tenantId, batch.id);
        const m08Result = readM08Checkpoint(batch.checkpoint);
        if (m08Result) {
          const delta = m08CounterDelta(m08Result, previousM08);
          counters = {
            rowsRead: counters.rowsRead + delta.rowsRead,
            rowsWritten: counters.rowsWritten + delta.rowsWritten,
            rowsHeld: counters.rowsHeld + delta.rowsHeld,
            rowsSkippedStructureOnly: counters.rowsSkippedStructureOnly + delta.rowsSkippedStructureOnly,
          };
        }
      }

      // B-LEG-M05-08b — projeção do acervo não toca os contadores genéricos: as linhas de veiculos_apresentar já
      // foram contadas uma vez no commitTable do acervo (lição M10: não contar o acervo duas vezes). A
      // reconciliação própria da projeção fecha lidas = projetadas + repetidas + histórico + espera.
      await this.projectM05Presentations(safeInput, batch.id, lease);

      await this.projectM03ConferenceEvidence(safeInput, batch.id, lease);

      // D9 — contadores do M02 por DELTA contra o checkpoint anterior do lote: retomar o mesmo lote
      // não conta duas vezes. A chave `m02` só entra no checkpoint final quando a projeção rodou.
      const previousM02 = m02CheckpointOf(batch.checkpoint);
      const m02Result = await this.projectM02Inspections(safeInput, batch.id, lease);
      if (m02Result) {
        counters = {
          rowsRead: counters.rowsRead + BigInt(m02Result.total - (previousM02?.total ?? 0)),
          rowsWritten: counters.rowsWritten + BigInt(
            m02Result.projected + m02Result.excluded - (previousM02 ? previousM02.projected + previousM02.excluded : 0),
          ),
          rowsHeld: counters.rowsHeld + BigInt(m02Result.held - (previousM02?.held ?? 0)),
          rowsSkippedStructureOnly: counters.rowsSkippedStructureOnly,
        };
      }

      // Peças têm partição própria. O manifesto relacional já contou as linhas que as referenciam.
      const m02Media = mediaSource && await this.repository.projectM02Media!(safeInput.tenantId, {
        ...mediaSource,
        copy: {
          async readPiece(reference) {
            try {
              return await mediaSource.copy.readPiece(reference);
            } catch {
              throw new Error("legacy_m02_private_copy_unavailable");
            }
          },
        },
        sourceSystem: safeInput.sourceSystem,
        importBatchId: batch.id,
        actorUserId: safeInput.actorUserId,
        requireProvenYard: true,
      }, lease);

      // B-LEG-M10-06a — DELTA contra o checkpoint anterior (mesmo padrão D9 do M02): retomar o lote
      // não conta o acervo M10 duas vezes. A reconciliação roda em memória ANTES do `commitTable`.
      const previousM10 = m10CheckpointOf(batch.checkpoint);
      const m10Result = await this.projectM10PaymentsFiscal(safeInput, batch.id, counters, previousM10, lease);
      if (m10Result) {
        counters = m10Result.counters;
      }

      reconcileLegacyImportCounters(counters);
      const countsByType = archivePlan && await reconcileYardRun(
        this.repository, safeInput, batch.id, archivePlan, yardInput, projectedYards, users, userOutcomes,
      );
      const issueSummary = await this.repository.readBatchIssueSummary?.(
        safeInput.tenantId, batch.id, readM08Checkpoint(batch.checkpoint)?.buyerAuctionExited,
      );
      const closingSnapshot = m01Result ? batch.source_snapshot : undefined;
      const openBlocking = await this.repository.countOpenBlockingIssues(safeInput.tenantId, batch.id, closingSnapshot)
        || issueSummary?.openBlocking;
      if (openBlocking) {
        throw new Error("legacy_import_blocking_issues_open");
      }
      if (m06Snapshot && m06Reconciliation) {
        await m06Reconciliation.generate(safeInput.tenantId, safeInput.actorUserId ?? null, m06Snapshot);
        if (expectedReconciliationVersions) {
          await m06Reconciliation.confirmVersions(safeInput.tenantId, batch.id, expectedReconciliationVersions);
        }
      }
      batch = await this.requireBatch(safeInput.tenantId, batch.id);
      const checkpointData = checkpointFields(batch.checkpoint);
      const m05PayoutSummary = inspectM05PayoutSummary(checkpointData.m05PayoutSummary);
      if (m05PayoutSummary.blocked || (safeInput.m05Projection && !m05PayoutSummary.summary)) {
        throw new Error("legacy_m05_archive_count_mismatch");
      }
      const nextCheckpoint: {
        nextTableIndex: number;
        complete: boolean;
        m01?: LegacyM01ProjectionCounters;
        m03?: M03ArchiveCheckpoint;
        m02?: Record<string, number>;
        m02SnapshotDate?: string;
        m02MediaManifestDigest?: string;
        m02InspectionManifest?: LegacyM02InspectionManifest;
        m02Media?: LegacyM02MediaCounters;
        m10?: LegacyM10ProjectionCounters;
        geographic?: LegacyGeographyCounters;
        departments?: LegacyDepartmentProjectionCounters;
        users?: Record<string, LegacyCutoverUserOutcome>;
        issueSummary?: NonNullable<typeof issueSummary>;
      } = {
        ...checkpointData,
        ...(countsByType && { countsByType }),
        nextTableIndex: safeInput.tables.length,
        complete: true,
      };
      if (userOutcomes) nextCheckpoint.users = Object.fromEntries(userOutcomes);
      const m03Checkpoint = m03CheckpointOf(batch.checkpoint);
      if (issueSummary?.reasons.length) nextCheckpoint.issueSummary = issueSummary;
      if (m03Checkpoint) nextCheckpoint.m03 = m03Checkpoint;
      if (departmentResult) nextCheckpoint.departments = departmentResult;
      else if (previousDepartments) nextCheckpoint.departments = previousDepartments;
      if (m01Result) nextCheckpoint.m01 = m01Result;
      if (geographicResult) nextCheckpoint.geographic = geographicResult;
      else if (previousGeographic) nextCheckpoint.geographic = previousGeographic;
      if (m02Result) {
        nextCheckpoint.m02 = {
          total: m02Result.total,
          projected: m02Result.projected,
          held: m02Result.held,
          ...(m02Result.excluded > 0 ? { excluded: m02Result.excluded } : {}),
        };
      }
      if (safeInput.m02SnapshotDate !== undefined) nextCheckpoint.m02SnapshotDate = safeInput.m02SnapshotDate;
      if (m02MediaManifestDigest !== undefined) nextCheckpoint.m02MediaManifestDigest = m02MediaManifestDigest;
      if (m02InspectionManifest !== undefined) nextCheckpoint.m02InspectionManifest = m02InspectionManifest;
      if (m02Media) {
        const { total, stored, absent, held } = m02Media;
        nextCheckpoint.m02Media = { total, stored, absent, held };
      }
      if (m10Result) {
        nextCheckpoint.m10 = m10Result.checkpoint;
      }

      // Para o batimento ANTES de liberar a lease no `finish`, evitando a corrida de um batimento
      // tardio enxergar a lease já deletada.
      await heartbeat?.stop();
      finished = await this.finishBatch(safeInput.tenantId, batch.id, safeInput, nextCheckpoint, counters, lease);
    } catch (error) {
      if (heartbeat) await heartbeat.stop().catch(() => {});
      await this.failBatchBestEffort(safeInput.tenantId, batch.id, lease);
      throw error;
    }
    return finished;
  }

  private async projectDepartmentTeams(
    input: RunLegacyImportInput,
    importBatchId: string,
    lease: LegacyImportLeaseIdentity | undefined,
  ): Promise<LegacyDepartmentProjectionCounters | null> {
    if (!this.repository.projectDepartmentTeams) return null;
    if (!input.departmentProjection) return null;

    return this.repository.projectDepartmentTeams(input.tenantId, {
      sourceSystem: input.sourceSystem,
      importBatchId,
      actorUserId: input.actorUserId,
      departmentRows: input.departmentProjection.departmentRows,
      userRows: input.departmentProjection.userRows,
    }, lease);
  }

  private async projectBranches(
    input: RunLegacyImportInput,
    importBatchId: string,
    lease: LegacyImportLeaseIdentity | undefined,
  ): Promise<void> {
    if (!this.repository.projectBranches) return;
    if (!input.branchProjection) return;
    await this.repository.projectBranches(input.tenantId, {
      sourceSystem: input.sourceSystem,
      importBatchId,
      actorUserId: input.actorUserId,
      sectorRows: input.branchProjection.sectorRows,
      uopRows: input.branchProjection.uopRows,
    }, lease);
  }

  private async projectTermTemplates(
    input: RunLegacyImportInput,
    importBatchId: string,
    lease: LegacyImportLeaseIdentity | undefined,
  ): Promise<void> {
    if (!this.repository.projectTermTemplates) return;
    if (!input.termTemplateProjection || !input.sourceOrganizationMap) return;
    await this.repository.projectTermTemplates(input.tenantId, {
      sourceSystem: input.sourceSystem,
      importBatchId,
      actorUserId: input.actorUserId,
      sourceOrganizationMap: input.sourceOrganizationMap,
      patioRows: input.termTemplateProjection.patioRows,
    }, lease);
  }

  private async projectYards(
    input: RunLegacyImportInput,
    workTables: readonly LegacyImportTableInput[],
    importBatchId: string,
    lease: LegacyImportLeaseIdentity | undefined,
  ): Promise<ReadonlyMap<string, string | null>> {
    const projection = getYardCreationInput({ ...input, tables: workTables });
    if (!projection?.patios.length) return new Map();
    if (!this.repository.projectYards) throw new Error("legacy_yard_projector_missing");
    if (!lease) throw new Error("legacy_yard_lease_required");

    return this.repository.projectYards(input.tenantId, {
      sourceSystem: input.sourceSystem,
      importBatchId,
      actorUserId: input.actorUserId,
      ...projection,
    }, lease);
  }

  private async projectM09Foundation(
    input: RunLegacyImportInput,
    importBatchId: string,
    lease: LegacyImportLeaseIdentity | undefined,
    actor: AuthenticatedActor | undefined,
  ): Promise<void> {
    if (!this.repository.projectM09Foundation) return;
    if (!input.m09Projection) return;
    const authenticatedOperatorId = actor?.tenantId === input.tenantId ? actor.userId : undefined;
    await this.repository.projectM09Foundation(input.tenantId, {
      ...input.m09Projection,
      sourceSystem: input.sourceSystem,
      importBatchId,
      actorUserId: input.actorUserId ?? authenticatedOperatorId,
      sourceOrganizationMap: input.sourceOrganizationMap,
    }, lease);
  }

  private async projectGeographicCatalog(
    input: RunLegacyImportInput,
    importBatchId: string,
    lease: LegacyImportLeaseIdentity | undefined,
  ): Promise<LegacyGeographyCounters | null> {
    if (!input.geographicProjection) return null;
    const project = this.repository.projectGeographicCatalog;
    if (!project) throw new Error("legacy_geographic_projector_missing");
    return project.call(this.repository, input.tenantId, {
      sourceSystem: input.sourceSystem,
      importBatchId,
      actorUserId: input.actorUserId,
      projection: input.geographicProjection,
    }, lease);
  }

  private async projectM05Archive(
    input: RunLegacyImportInput,
    importBatchId: string,
    lease: LegacyImportLeaseIdentity | undefined,
  ): Promise<void> {
    if (!input.m05Projection) return;
    if (!this.repository.projectM05Archive) throw new Error("legacy_m05_archive_target_missing");
    await this.repository.projectM05Archive(input.tenantId, {
      ...input.m05Projection,
      sourceSystem: input.sourceSystem,
      importBatchId,
      actorUserId: input.actorUserId,
      sourceOrganizationMap: input.sourceOrganizationMap,
    }, lease);
  }

  private assertM04Preflight(input: RunLegacyImportInput, existing: LegacyImportBatch | undefined): void {
    if (!input.m04Projection) {
      if (m04CheckpointOf(existing?.checkpoint)) throw new Error("legacy_m04_checkpoint_identity_mismatch");
      return;
    }
    const otherProjection = Object.entries(input).some(([name, value]) =>
      name !== "m04Projection" && name.endsWith("Projection") && value !== undefined);
    if (input.columns.length || input.tables.length || Object.keys(input.manifest).length || otherProjection
      || input.m08People || input.targetYardLegacyId != null) {
      throw new Error("legacy_m04_mixed_mode");
    }
    if (input.scope !== "finance") throw new Error("legacy_m04_scope_invalid");
    if (existing && (
      existing.scope !== input.scope ||
      existing.source_snapshot !== input.sourceSnapshot ||
      existing.extractor_version !== input.extractorVersion ||
      existing.transformer_version !== input.transformerVersion ||
      existing.dictionary_version !== input.dictionaryVersion
    )) {
      throw new Error("legacy_m04_checkpoint_identity_mismatch");
    }
    const project = input.m04Projection.financialMoney ? this.repository.projectM04Batch : this.repository.projectM04Archive;
    if (!project || !this.repository.m04ProveSource || !this.repository.countOpenM04BlockingHolds
      || (!this.repository.createBatchAndAcquireLease && !this.repository.acquireLeaseForBatch)
      || (input.existingBatchId && !this.repository.acquireLeaseForBatch)) {
      throw new Error("legacy_m04_archive_target_missing");
    }
    assertM04Manifest(input.m04Projection);
    if (input.m04Projection.reconciliation && !this.repository.finishBatchAndReleaseLease) {
      throw new Error("legacy_m04_reconciliation_target_missing");
    }
  }

  private async projectM05Presentations(
    input: RunLegacyImportInput,
    importBatchId: string,
    lease: LegacyImportLeaseIdentity | undefined,
  ): Promise<void> {
    if (!input.m05PresentationsProjection) return;
    if (!this.repository.projectM05Presentations) throw new Error("legacy_m05_presentation_target_missing");
    const sourceRecords = this.presentationSources(input);
    await this.repository.projectM05Presentations(input.tenantId, {
      sourceSystem: input.sourceSystem,
      importBatchId,
      sourceRecords,
      actorUserId: input.actorUserId,
      saveReconciliation: input.m05PresentationsProjection.saveReconciliation,
    }, lease);
  }

  private presentationSources(input: RunLegacyImportInput) {
    // Na retomada o checkpoint pode ter pulado o commitTable. A mesma transformação do M14
    // recupera as identidades do manifesto, inclusive de arquivos deduplicados em outro lote.
    const table = input.tables.find(({ name }) => name === LEGACY_M05_PRESENTATION_SOURCE_TABLE);
    if (!table) throw new Error("legacy_m05_presentation_source_missing");
    const plan = {
      sourceSystem: input.sourceSystem,
      table: table.name,
      keyColumns: table.keyColumns,
      businessDateColumn: table.businessDateColumn,
      cleanup: table.cleanup,
      columns: input.columns.filter((column) => column.table === table.name),
    };
    return table.rows.map((row) => {
      const { sourceKey, integritySha256 } = transformLegacyRow(plan, row).record;
      return { sourceKey, integritySha256 };
    });
  }

  private async projectM03ConferenceEvidence(
    input: RunLegacyImportInput,
    importBatchId: string,
    lease: LegacyImportLeaseIdentity | undefined,
  ): Promise<void> {
    if (!input.m03ConferenceProjection) return;
    if (!this.repository.projectM03ConferenceEvidence) throw new Error("legacy_m03_conference_target_missing");
    await this.repository.projectM03ConferenceEvidence(input.tenantId, {
      ...input.m03ConferenceProjection,
      sourceSystem: input.sourceSystem,
      importBatchId,
      actorUserId: input.actorUserId,
    }, lease);
  }

  private async projectM02Inspections(
    input: RunLegacyImportInput,
    importBatchId: string,
    lease: LegacyImportLeaseIdentity | undefined,
  ): Promise<LegacyM02InspectionCounters | null> {
    if (!this.repository.projectM02Inspections) return null;
    if (!input.m02Projection) return null;
    return this.repository.projectM02Inspections(input.tenantId, {
      sourceSystem: input.sourceSystem,
      importBatchId,
      actorUserId: input.actorUserId,
      snapshotDate: input.m02Projection.snapshotDate,
      ...(input.m02SnapshotDate !== undefined && { requireProvenYard: true }),
      tables: input.m02Projection.tables,
    }, lease);
  }

  private async assertM01Preconditions(input: RunLegacyImportInput): Promise<string | null> {
    if (!input.m01Projection) return null;
    const cutoverDate = requireLegacyM14CutoverDate(this.readCutoverDate());
    if ("contractVersion" in input.m01Projection) requireApprovedM01Projection(input.m01Projection, cutoverDate);
    if (!this.repository.readTenantModules) throw new Error("legacy_m01_modules_reader_missing");
    const modules = normalizeModuleKeys(await this.repository.readTenantModules(input.tenantId));
    const required = ["patios"];
    const missing = required.filter((key) => !modules.includes(key)).sort();
    if (missing.length > 0) throw new Error(`legacy_import_modules_missing:${missing.join(",")}`);
    if (!this.repository.projectM01Processes) throw new Error("legacy_m01_projection_target_missing");
    if (!this.repository.projectM08People || !this.repository.linkM08ProcessRoles) {
      throw new Error("legacy_m08_projection_target_missing");
    }
    assertM01ExcludedSignals(input.m01Projection.excludedSignals);
    return cutoverDate;
  }

  private async projectM01Processes(
    input: RunLegacyImportInput,
    actor: AuthenticatedActor | undefined,
    importBatchId: string,
    cutoverDate: string | null,
    lease: LegacyImportLeaseIdentity | undefined,
  ): Promise<LegacyM01ProjectionCounters | null> {
    if (!input.m01Projection) return null;
    if (!this.repository.projectM01Processes || cutoverDate === null) throw new Error("legacy_m01_projection_target_missing");
    if (!lease) throw new Error("legacy_import_lease_required");
    if (!actor || !input.m08People || !this.repository.projectM08People || !this.repository.linkM08ProcessRoles) {
      throw new Error("legacy_m08_projection_target_missing");
    }
    const people = {
      ...input.m08People, actor, importBatchId, sourceSystem: input.sourceSystem,
      sourceOrganizationMap: input.sourceOrganizationMap,
    };
    await this.repository.projectM08People(input.tenantId, people, lease);
    let plan: LegacyM01LinkPlan | undefined;
    const counters = await this.repository.projectM01Processes(input.tenantId, {
      ...input.m01Projection,
      sourceSystem: input.sourceSystem,
      importBatchId,
      actorUserId: input.actorUserId,
      cutoverDate,
    }, lease, (linkPlan) => { plan = linkPlan; });
    if (!plan) throw new Error("legacy_m01_link_plan_missing");
    await this.repository.linkM08ProcessRoles(input.tenantId, { ...people, plan }, lease);
    return counters;
  }

  private async projectM10PaymentsFiscal(
    input: RunLegacyImportInput,
    importBatchId: string,
    counters: LegacyImportCounters,
    previous: LegacyM10ProjectionCounters | null,
    lease: LegacyImportLeaseIdentity | undefined,
  ): Promise<{ readonly counters: LegacyImportCounters; readonly checkpoint: LegacyM10ProjectionCounters } | null> {
    if (!input.m10Projection) return null;
    const result = transformLegacyM10PaymentsFiscal(input.m10Projection);
    const report = reconcileLegacySnapshot(toLegacyM10ReconciliationSnapshot(importBatchId, result));
    if (report.status !== "ready") {
      throw new Error(
        `legacy_m10_reconciliation_blocked:${report.blockers.map((blocker) => blocker.code).sort().join(",")}`,
      );
    }
    const full = result.counters;
    const nextCounters: LegacyImportCounters = {
      rowsRead: counters.rowsRead + BigInt(full.total - (previous?.total ?? 0)),
      rowsWritten: counters.rowsWritten + BigInt(full.written - (previous?.written ?? 0)),
      rowsHeld: counters.rowsHeld + BigInt(full.held - (previous?.held ?? 0)),
      rowsSkippedStructureOnly: counters.rowsSkippedStructureOnly,
    };
    await this.repository.commitTable(input.tenantId, {
      ...input,
      batchId: importBatchId,
      table: LEGACY_M10_RECONCILIATION_TABLE,
      nextTableIndex: input.tables.length,
      records: result.records,
      issues: result.issues,
      counters: nextCounters,
      actorUserId: input.actorUserId,
    }, lease);
    return { counters: nextCounters, checkpoint: full };
  }

  private async requireBatch(tenantId: string, batchId: string): Promise<LegacyImportBatch> {
    const batch = await this.repository.findBatch(tenantId, batchId);
    if (!batch) throw new Error("legacy_import_batch_not_found");
    return batch;
  }

  private async acquireLeaseForBatch(
    tenantId: string,
    batchId: string,
    tariffIdentity?: string | null,
    m02InspectionManifest?: LegacyM02InspectionManifest,
  ): Promise<LegacyImportLeaseIdentity | undefined> {
    // Sem suporte a lease no repositório, a carga segue o caminho legado (sem fence). Isso preserva
    // os testes unitários com repositórios-mock e os cenários de replay idempotente pré-existentes.
    if (!this.repository.acquireLeaseForBatch) return undefined;
    return this.repository.acquireLeaseForBatch(tenantId, batchId, tariffIdentity, m02InspectionManifest);
  }

  private async heartbeatLease(tenantId: string, lease: LegacyImportLeaseIdentity): Promise<void> {
    if (!this.repository.heartbeatLegacyImportLease) return;
    await this.repository.heartbeatLegacyImportLease(tenantId, lease);
  }

  private async finishBatch(
    tenantId: string,
    batchId: string,
    input: RunLegacyImportInput,
    checkpoint: {
      nextTableIndex: number;
      complete: boolean;
      m02?: Record<string, number>;
      m10?: LegacyM10ProjectionCounters;
      geographic?: LegacyGeographyCounters;
    },
    counters: LegacyImportCounters,
    lease: LegacyImportLeaseIdentity | undefined,
    state: "done" | "paused" | "failed" = "done",
    m04Reconciliation?: M04ArchiveProjectionInput,
  ): Promise<LegacyImportBatch> {
    const resume = {
      ...input,
      checkpoint,
      counters,
      state,
      m08LinkPassRan: input.m01Projection !== undefined,
      finishedAt: new Date(),
      ...(m04Reconciliation ? { m04Reconciliation } : {}),
    };
    if (this.repository.finishBatchAndReleaseLease && lease) {
      return this.repository.finishBatchAndReleaseLease(tenantId, batchId, resume, lease);
    }
    return this.repository.resumeBatch(tenantId, batchId, resume);
  }

  private async failBatchBestEffort(
    tenantId: string,
    batchId: string,
    lease: LegacyImportLeaseIdentity | undefined,
  ): Promise<void> {
    if (!this.repository.failBatchAndReleaseLease || !lease) return;
    try {
      await this.repository.failBatchAndReleaseLease(tenantId, batchId, lease);
    } catch {
      // Best-effort: nunca mascarar o erro primário da carga.
    }
  }
}

function assertM06ReportCheckpoint(
  checkpoint: unknown,
  sourceDigest: string | undefined,
  expectedVersions: readonly string[] | undefined,
): LegacyReconciliationSnapshot | undefined {
  const saved = checkpointFields(checkpoint);
  const snapshot = saved.m06ReconciliationSnapshot as LegacyReconciliationSnapshot | undefined;
  if ((snapshot !== undefined || saved.expectedReconciliationVersions !== undefined) && (
    saved.m06ReconciliationSourceDigest !== sourceDigest ||
    JSON.stringify(saved.expectedReconciliationVersions) !== JSON.stringify(expectedVersions)
  )) {
    throw new Error("legacy_import_checkpoint_identity_mismatch:reconciliation_versions_or_m06_source");
  }
  return snapshot;
}

function digestM06Source(input: RunLegacyImportInput, projection: NonNullable<RunLegacyImportInput["m06Projection"]>): string {
  const canonical = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item === "bigint") return item.toString();
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1));
  });
  const rows = Object.fromEntries(Object.entries(projection.rows).map(([table, records]) =>
    [table, (records ?? []).map(canonical).sort()]));
  return createHash("sha256").update(canonical({
    sourceSystem: input.sourceSystem,
    sourceOrganizationMap: input.sourceOrganizationMap ?? {},
    inventory: projection.inventory.map(canonical).sort(),
    rows,
    vehicleItems: (projection.vehicleItems ?? []).map(canonical).sort(),
  })).digest("hex");
}

// Ordenar mantém a multiplicidade e permite replay em outra ordem.
function presentationDigest(records: readonly { sourceKey: string; integritySha256: string }[]): string {
  const identities = records.map(({ sourceKey, integritySha256 }) => JSON.stringify([sourceKey, integritySha256]));
  return createHash("sha256").update(JSON.stringify(identities.sort())).digest("hex");
}

function checkpointIndex(value: unknown): number {
  if (typeof value !== "object" || value === null || !("nextTableIndex" in value)) return 0;
  const next = (value as { nextTableIndex?: unknown }).nextTableIndex;
  return Number.isInteger(next) && Number(next) >= 0 ? Number(next) : 0;
}

function assertResumeIdentity(batch: LegacyImportBatch, input: RunLegacyImportInput): void {
  const field = legacyImportBatchIdentityMismatch(batch, input);
  if (field) throw new Error(`legacy_import_checkpoint_identity_mismatch:${field}`);
}

function departmentCheckpointOf(value: unknown): LegacyDepartmentProjectionCounters | null {
  if (typeof value !== "object" || value === null || !("departments" in value)) return null;
  const departments = (value as { departments?: unknown }).departments;
  if (typeof departments !== "object" || departments === null) return null;
  const state = departments as Record<string, unknown>;
  return {
    total: Number(state.total ?? 0),
    created: Number(state.created ?? 0),
    existing: Number(state.existing ?? 0),
    held: Number(state.held ?? 0),
  };
}

/** Estado anterior dos contadores do M02 no checkpoint do lote (D9); null quando nunca rodou. */
function m02CheckpointOf(value: unknown): LegacyM02InspectionCounters | null {
  if (typeof value !== "object" || value === null || !("m02" in value)) return null;
  const m02 = (value as { m02?: unknown }).m02;
  if (typeof m02 !== "object" || m02 === null) return null;
  const state = m02 as Record<string, unknown>;
  return {
    total: Number(state.total ?? 0),
    projected: Number(state.projected ?? 0),
    held: Number(state.held ?? 0),
    excluded: Number(state.excluded ?? 0),
  };
}

/** Linhas do M01 com destino (processo, já carregado ou excluído no arquivo): o que não é espera. */
function m01Accounted(counters: LegacyM01ProjectionCounters): number {
  return counters.projected + counters.alreadyLoaded + counters.excluded;
}

function m01CheckpointOf(value: unknown): LegacyM01ProjectionCounters | null {
  if (typeof value !== "object" || value === null || !("m01" in value)) return null;
  const m01 = (value as { m01?: unknown }).m01;
  if (typeof m01 !== "object" || m01 === null) return null;
  const state = m01 as Record<string, unknown>;
  return {
    total: Number(state.total ?? 0),
    projected: Number(state.projected ?? 0),
    held: Number(state.held ?? 0),
    alreadyLoaded: Number(state.alreadyLoaded ?? 0),
    excluded: Number(state.excluded ?? 0),
    pendingByReason: reasonCounts(state.pendingByReason),
    excludedByReason: reasonCounts(state.excludedByReason),
    noticesByReason: reasonCounts(state.noticesByReason),
  };
}

function reasonCounts(value: unknown): Readonly<Record<string, number>> {
  return typeof value === "object" && value !== null ? (value as Readonly<Record<string, number>>) : {};
}

export function requireLegacyM14CutoverDate(value: string | undefined): string {
  if (!value) throw new Error("legacy_m14_cutover_date_missing");
  return value;
}

/** Estado anterior dos contadores do M10 no checkpoint do lote; null quando nunca rodou. */
function m10CheckpointOf(value: unknown): LegacyM10ProjectionCounters | null {
  if (typeof value !== "object" || value === null || !("m10" in value)) return null;
  const m10 = (value as { m10?: unknown }).m10;
  if (typeof m10 !== "object" || m10 === null) return null;
  const state = m10 as Record<string, unknown>;
  return { total: Number(state.total ?? 0), written: Number(state.written ?? 0), held: Number(state.held ?? 0) };
}

function geographicCheckpointOf(value: unknown): LegacyGeographyCounters | null {
  if (typeof value !== "object" || value === null || !("geographic" in value)) return null;
  const geographic = (value as { geographic?: unknown }).geographic;
  if (typeof geographic !== "object" || geographic === null) return null;
  const state = geographic as Record<string, unknown>;
  return {
    total: Number(state.total ?? 0),
    projected: Number(state.projected ?? 0),
    held: Number(state.held ?? 0),
    structureOnly: Number(state.structureOnly ?? 0),
  };
}

function countersFromBatch(batch: LegacyImportBatch): LegacyImportCounters {
  return {
    rowsRead: batch.rows_read,
    rowsWritten: batch.rows_written,
    rowsHeld: batch.rows_held,
    rowsSkippedStructureOnly: batch.rows_skipped_structure_only,
  };
}

const LEGACY_M14_TABLE_COUNT = 27;
const GEOGRAPHIC_SOURCE_TABLES = new Set(["cidades", "cidades_ibge", "uf_atendida", "unid_fed"]);

function assertGeographicProjectionChannel(input: RunLegacyImportInput): void {
  if (!input.geographicProjection) return;
  const overlap = input.tables.map((table) => table.name).filter((name) => GEOGRAPHIC_SOURCE_TABLES.has(name));
  if (overlap.length > 0) throw new Error(`legacy_geographic_input_ambiguous:${overlap.sort().join(",")}`);
}

function assertManifest(
  columns: readonly LegacyColumnPlan[],
  tables: readonly LegacyImportTableInput[],
  manifest: Readonly<Record<string, number>>,
): void {
  const expectedTables = new Set(columns.map((column) => column.table));
  if (expectedTables.size !== LEGACY_M14_TABLE_COUNT) {
    throw new Error(`legacy_table_plan_count:${expectedTables.size}`);
  }
  const inputTables = new Set(tables.map((table) => table.name));
  const missingTables = [...expectedTables].filter((name) => !inputTables.has(name)).sort();
  const extraTables = [...inputTables].filter((name) => !expectedTables.has(name)).sort();
  if (missingTables.length > 0 || extraTables.length > 0) {
    throw new Error(`legacy_manifest_tables:missing=${missingTables.join(",")}:extra=${extraTables.join(",")}`);
  }
  const manifestTables = new Set(Object.keys(manifest));
  const missingManifest = [...expectedTables].filter((name) => !manifestTables.has(name)).sort();
  const extraManifest = [...manifestTables].filter((name) => !expectedTables.has(name)).sort();
  if (missingManifest.length > 0 || extraManifest.length > 0) {
    throw new Error(`legacy_manifest_counts:missing=${missingManifest.join(",")}:extra=${extraManifest.join(",")}`);
  }
  for (const table of tables) {
    const expected = manifest[table.name];
    if (!Number.isSafeInteger(expected) || expected < 0) {
      throw new Error(`legacy_manifest_rows_invalid:${table.name}`);
    }
    if (table.rows.length !== expected) {
      throw new Error(`legacy_table_count:${table.name}:${table.rows.length}:${expected}`);
    }
  }
}

function assertAuthorizedTenant(tenantId: string): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(tenantId)) {
    throw new Error("legacy_tenant_context_required");
  }
}

function hasTenantSourceColumn(rows: readonly LegacySourceRow[]): boolean {
  return rows.some((row) => Object.keys(row).some((column) => /(?:^|_)empresa$|(?:^|_)matriz$/.test(column)));
}

/** Vincula a origem declarada. A confirmação posterior da custódia não muda a identidade da peça. */
function digestM02MediaManifest({ pieces, counters = [] }: NonNullable<RunLegacyImportInput["m02Media"]>): string {
  const origins = pieces.map(({ sourceRef, sourceTable, sourceKey, sourceColumn, kind, stage, position }) =>
    JSON.stringify([sourceRef, sourceTable, sourceKey, sourceColumn, kind, stage, position])).sort();
  const declared = counters.map(({ sourceTable, sourceKey, column, declared }) =>
    JSON.stringify([sourceTable, sourceKey, column, declared])).sort();
  return createHash("sha256").update(JSON.stringify([origins, declared])).digest("hex");
}

function requireOrganizationMap(input: RunLegacyImportInput, table: Pick<LegacyImportTableInput, "rows">): void {
  if (!hasTenantSourceColumn(table.rows)) return;
  if (!input.sourceOrganizationMapVersion || input.sourceOrganizationMapVersion.trim().length === 0) {
    throw new Error("legacy_import_decision_required:D-M14-05:empresa_organization_mapping");
  }
  if (!input.sourceOrganizationMap || typeof input.sourceOrganizationMap !== "object" || Array.isArray(input.sourceOrganizationMap)) {
    throw new Error("legacy_import_decision_required:D-M14-05:empresa_organization_mapping");
  }
}

const BRANCH_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function resolveBranchId(row: LegacySourceRow, map: Readonly<Record<string, string>>): string | null {
  const empresaColumn = Object.keys(row).find((column) => /(?:^|_)empresa$/.test(column));
  if (!empresaColumn) return null;
  const raw = row[empresaColumn];
  if (raw === null || raw === undefined || String(raw).trim().length === 0) return null;
  const code = String(raw).trim();
  const branchId = map[code];
  if (!branchId) {
    throw new Error(`legacy_import_decision_required:D-M14-05:unmapped_empresa:${empresaColumn}:${code}`);
  }
  if (!BRANCH_ID.test(branchId)) {
    throw new Error(`legacy_import_invalid_branch_id:${empresaColumn}:${code}`);
  }
  return branchId;
}

function cutoverUserProjectionDigest(
  projection: NonNullable<RunLegacyImportInput["userProjection"]>,
  userTable: LegacyImportTableInput,
): string {
  const profiles = userTable.rows.map((row) => resolveLegacyPermissionMapping(
    { ...row, us_id: String(row.us_id ?? "").trim() } as LegacyUserRow, projection.profileMap,
  ));
  return createHash("sha256").update(JSON.stringify({
    cutoverAt: projection.cutoverAt.toISOString(),
    businessTimeZone: projection.businessTimeZone,
    profiles,
    activityByUser: [...projection.activityByUser].sort(([a], [b]) => a.localeCompare(b)),
    yardLegacyIdsBySector: [...projection.yardLegacyIdsBySector].sort(([a], [b]) => a.localeCompare(b)),
    chosenYardLegacyIdsByUser: [...projection.chosenYardLegacyIdsByUser].sort(([a], [b]) => a.localeCompare(b)),
  }, (_key, value: unknown) => typeof value === "bigint" ? String(value) : value)).digest("hex");
}

export function prepareLegacyUserSelection(
  input: RunLegacyImportInput,
  snapshotTables: readonly LegacyImportTableInput[],
) {
  const projection = input.userProjection!;
  const users = input.tables.find(({ name }) => name === "usuarios")!;
  const sourceMap = input.sourceOrganizationMap ?? {};
  const projectableYards = new Map<string, string>();
  for (const row of snapshotTables.find(({ name }) => name === "patios")?.rows ?? []) {
    const key = positiveLegacyId(row.pa_id);
    if (key !== null && Object.hasOwn(sourceMap, String(row.pa_empresa ?? "").trim())) {
      if (projectableYards.has(key)) throw new Error("legacy_import_yard_key_ambiguous:patios");
      projectableYards.set(key, String(row.pa_id).trim());
    }
  }

  const [selected] = selectLegacyImportYardTables({
    targetYardLegacyId: input.targetYardLegacyId!,
    tables: [users],
    userYardScope: { ...projection, mappedYardLegacyIds: [...projectableYards.keys()] },
  });
  const scope = selected!.userYardScope!;
  const rows = users.rows.map((row) => ({ ...row, us_id: String(row.us_id ?? "").trim() }) as LegacyUserRow);
  const sourceKeys = rows.filter(({ us_id }) => {
    const key = positiveLegacyId(us_id)!;
    return scope.selected.has(key) || scope.pending.has(key);
  }).map(({ us_id }) => String(us_id));
  return { projectableYards, scope, rows, sourceKeys };
}

export async function projectLegacyUserDecisions(
  repository: Pick<LegacyImportRepository, "listRecordMapsBySource">,
  input: RunLegacyImportInput,
  { projectableYards, scope, rows }: ReturnType<typeof prepareLegacyUserSelection>,
  projectedYards: ReadonlyMap<string, string | null>,
) {
  const projection = input.userProjection!;
  const sourceMap = input.sourceOrganizationMap ?? {};
  const materialized = new Map<string, string | null>();
  for (const [rawKey, id] of projectedYards) {
    const key = positiveLegacyId(rawKey);
    if (key !== null && projectableYards.has(key)) materialized.set(key, id);
  }
  for (const key of new Set([...scope.selected.values()].flatMap(({ yardLegacyIds }) => yardLegacyIds))) {
    if (materialized.has(key)) continue;
    const maps = await repository.listRecordMapsBySource(input.tenantId, input.sourceSystem, "patios", projectableYards.get(key)!);
    const ids = new Set(maps.filter(({ target_model }) => target_model === "Yard").map(({ target_id }) => target_id));
    materialized.set(key, ids.size === 1 ? [...ids][0]! : null);
  }

  const yardsByUser = new Map<string, readonly string[]>();
  const decisions = reconcileLegacyUsers(rows, (row) => {
    const key = positiveLegacyId(row.us_id)!;
    const yardIds = (scope.selected.get(key)?.yardLegacyIds ?? []).map((id) => materialized.get(id));
    if (yardIds.length && yardIds.every((id): id is string => id != null)) {
      yardsByUser.set(key, [...new Set(yardIds)]);
    }
    const bothCompaniesResolved = [row.us_empresa, row.us_empresa_acesso].every((company) =>
      Object.hasOwn(sourceMap, String(company ?? "").trim()));
    return {
      cutoverAt: projection.cutoverAt,
      businessTimeZone: projection.businessTimeZone,
      activityEvidence: projection.activityByUser.get(key),
      organizationMapping: input.sourceOrganizationMapVersion
        ? { version: input.sourceOrganizationMapVersion, approvedByRole: "group_admin", bothCompaniesResolved }
        : undefined,
      permissionMapping: resolveLegacyPermissionMapping(row, projection.profileMap),
      operationalScopeResolved: yardsByUser.has(key),
    };
  });
  return decisions.flatMap((decision) => {
    const key = positiveLegacyId(decision.sourceKey)!;
    if (!scope.selected.has(key) && !scope.pending.has(key)) return [];
    const availableYardIds = yardsByUser.get(key) ?? [];
    const yardIds = decision.status === "awaiting_invitation" ? availableYardIds : [];
    return [{ decision, yardIds, availableYardIds }];
  });
}

async function persistLegacyUserOutcomes(
  repository: LegacyImportRepository,
  input: RunLegacyImportInput,
  users: ReturnType<typeof prepareLegacyUserSelection>,
  projectedYards: ReadonlyMap<string, string | null>,
  importBatchId: string,
  lease: LegacyImportLeaseIdentity | undefined,
): Promise<ReadonlyMap<string, LegacyCutoverUserOutcome>> {
  if (!lease) throw new Error("legacy_user_cutover_lease_required");
  const outcomes = new Map<string, LegacyCutoverUserOutcome>();
  for (const { decision, yardIds } of await projectLegacyUserDecisions(repository, input, users, projectedYards)) {
    outcomes.set(decision.sourceKey, await repository.persistCutoverUser!(input.tenantId, {
      importBatchId,
      actorUserId: input.actorUserId,
      businessTimeZone: input.userProjection!.businessTimeZone,
      decision,
      yardIds,
    }, lease));
  }
  return outcomes;
}

function getYardCreationInput(input: RunLegacyImportInput): LegacyYardCreationInput | undefined {
  const patios = input.tables.find(({ name }) => name === "patios")?.rows;
  if (!patios || !input.yardProjection) return;
  return {
    patios,
    validatedBranchByCompany: new Map(Object.entries(input.sourceOrganizationMap ?? {})),
    criteriaByCompany: input.yardProjection.criteriaByCompany,
  };
}

function transformImportRows(
  input: RunLegacyImportInput, table: LegacyImportTableInput,
  columns: readonly LegacyColumnPlan[], rows: readonly LegacySourceRow[],
) {
  const map = input.sourceOrganizationMap ?? {};
  return rows.map((row) => {
    const item = transformLegacyRow({
      sourceSystem: input.sourceSystem, table: table.name, keyColumns: table.keyColumns,
      businessDateColumn: table.businessDateColumn, cleanup: table.cleanup, columns,
    }, row);
    // Em pátios da virada, a falta de de-para vira espera após o acervo.
    const branchId = table.name === "patios" && input.yardProjection
      && !Object.hasOwn(map, String(row.pa_empresa ?? "").trim())
      ? null
      : resolveBranchId(row, map);
    return { ...item, record: { ...item.record, branchId } };
  });
}

function prepareYardArchive(input: RunLegacyImportInput, projectedUsersTable: string | undefined) {
  return input.tables
    .filter(({ name }) => name !== projectedUsersTable)
    .map((table) => {
      const sourceTable = table.name;
      const columns = input.columns.filter(({ table: name }) => name === sourceTable);
      requireOrganizationMap(input, table);
      const transformed = transformImportRows(input, table, columns, table.rows);
      const rows = transformed.map(({ record, issues }) =>
        ({ sourceKey: record.sourceKey, holds: issues.filter(({ severity }) => severity !== "info") }));
      const sourceKeys = rows.map(({ sourceKey }) => sourceKey);
      const [counts] = reconcileLegacyImportCountsByType(
        [{ sourceTable, sourceKeys }],
        rows.map(({ sourceKey, holds }) => ({ sourceTable, sourceKey, disposition: holds.length ? "held" : "entered" })),
      );
      return { sourceTable, sourceKeys, rows, counts: counts!, transformed };
    });
}

async function previewYardRun(
  repository: LegacyImportRepository,
  input: RunLegacyImportInput,
  yards: LegacyYardCreationInput | undefined,
  users: ReturnType<typeof prepareLegacyUserSelection> | undefined,
  archivePlan: ReturnType<typeof prepareYardArchive>,
) {
  const checkedYards = yards && await repository.previewYards?.(input.tenantId, {
    ...yards, sourceSystem: input.sourceSystem, actorUserId: input.actorUserId,
  });
  const yardPreview = checkedYards?.summary ?? (yards && projectYardCreationPreview(yards));
  const projectedYards = new Map(checkedYards?.destinations);
  if (!checkedYards && yards && yardPreview && users) {
    const held = new Set(yardPreview.holds.map(({ sourceKey }) => sourceKey));
    for (const row of yards.patios) {
      const sourceKey = String(row.pa_id).trim();
      // A decisão de usuário só precisa saber se todos os pátios estarão disponíveis.
      if (!held.has(sourceKey)) projectedYards.set(sourceKey, sourceKey);
    }
  }
  const userPreview = users && await previewLegacyUsers(repository, input, users, projectedYards);
  const archivePreview = new Map(archivePlan.map(({ sourceTable, rows, counts }) => [sourceTable, {
    sourceTable, sourceCount: counts.sourceCount, wouldArchiveCount: counts.wouldCreateCount, holdCount: counts.holdCount,
    holds: rows.flatMap(({ holds }) => holds.length ? [{
      sourceKeyRef: holds[0]!.sourceKeyRef,
      issueCodes: [...new Set(holds.map(({ issueCode }) => issueCode))],
    }] : []),
  }]));
  return input.tables.map(({ name }) => {
    if (name === "patios" && yardPreview) return yardPreview;
    if (name === "usuarios" && userPreview) return userPreview;
    return archivePreview.get(name)!;
  });
}

async function previewLegacyUsers(
  repository: LegacyImportRepository,
  input: RunLegacyImportInput,
  users: ReturnType<typeof prepareLegacyUserSelection>,
  projectedYards: ReadonlyMap<string, string | null>,
) {
  const sourceTable = "usuarios";
  const decisions = await projectLegacyUserDecisions(repository, input, users, projectedYards);
  const outcomes: readonly LegacyCutoverUserOutcome[] = repository.previewCutoverUsers
    ? await repository.previewCutoverUsers(input.tenantId, decisions.map((row) => ({
      ...row, businessTimeZone: input.userProjection!.businessTimeZone, actorUserId: input.actorUserId,
    })), input.existingBatchId)
    : decisions.map(({ decision }) => {
      const outcome = decideCutoverUser({
        origin: decision, targetUserId: decision.sourceKey, existingUserId: null,
        emailOwnerId: null, previousHoldReason: null,
      });
      if (outcome.kind === "hold" || outcome.kind === "authority_review") {
        return { kind: "held", reason: outcome.reason };
      }
      return { kind: outcome.kind === "archive" ? "archived" : "entered", reason: decision.reason };
    });
  if (outcomes.length !== decisions.length) throw new LegacyImportCountMismatchError(sourceTable);
  const projections = decisions.map(({ decision }, index) => ({ sourceKey: decision.sourceKey, outcome: outcomes[index]! }));
  const holds = projections.flatMap(({ sourceKey, outcome }) =>
    outcome.kind === "held"
      ? [{ sourceKeyRef: legacyIssueKeyRef(input.sourceSystem, sourceTable, sourceKey), reason: outcome.reason }]
      : []);
  const wouldArchiveCount = outcomes.filter(({ kind }) => kind === "archived").length;
  const [counts] = reconcileLegacyImportCountsByType(
    [{ sourceTable, sourceKeys: users.sourceKeys }],
    projections.map(({ sourceKey, outcome }) => ({
      sourceTable, sourceKey,
      disposition: outcome.kind === "held" ? "held" : "entered",
    })),
  );
  return { ...counts!, wouldCreateCount: counts!.wouldCreateCount - wouldArchiveCount, wouldArchiveCount, holds };
}

async function reconcileYardRun(
  repository: LegacyImportRepository,
  input: RunLegacyImportInput,
  batchId: string,
  archivePlan: ReturnType<typeof prepareYardArchive>,
  yards: LegacyYardCreationInput | undefined,
  projectedYards: ReadonlyMap<string, string | null>,
  users: ReturnType<typeof prepareLegacyUserSelection> | undefined,
  userOutcomes: ReadonlyMap<string, LegacyCutoverUserOutcome> | undefined,
) {
  const archiveSelection = archivePlan.map(({ sourceTable, sourceKeys }) => ({ sourceTable, sourceKeys }));
  const keysByTable = new Map(archiveSelection.map(({ sourceTable, sourceKeys }) => [sourceTable, sourceKeys]));
  const results: LegacyImportRowOutcome[] = [];
  if (archiveSelection.some(({ sourceKeys }) => sourceKeys.length > 0)) {
    for (const outcome of await repository.readYardArchiveOutcomes!(input.tenantId, batchId, input.sourceSystem, archiveSelection)) {
      results.push(outcome);
    }
  }
  if (yards) {
    keysByTable.set("patios", yards.patios.map((row) => String(row.pa_id).trim()));
    for (const [sourceKey, target] of projectedYards) {
      results.push({ sourceTable: "patios", sourceKey, disposition: target === null ? "held" : "entered" });
    }
  }
  if (users) {
    keysByTable.set("usuarios", users.sourceKeys);
    for (const [sourceKey, { kind }] of userOutcomes ?? []) {
      // O usuário histórico sem cadastro segue no acervo e não ocupa uma espera.
      results.push({ sourceTable: "usuarios", sourceKey, disposition: kind === "held" ? "held" : "entered" });
    }
  }
  const selection = input.tables.map(({ name }) => ({ sourceTable: name, sourceKeys: keysByTable.get(name)! }));
  return reconcileLegacyImportCountsByType(selection, results).map(({ sourceTable, sourceCount, wouldCreateCount, holdCount }) =>
    ({ sourceTable, sourceCount, enteredCount: wouldCreateCount, holdCount }));
}

function checkpointFields(checkpoint: unknown): Record<string, unknown> {
  return checkpoint && typeof checkpoint === "object" && !Array.isArray(checkpoint) ? checkpoint as Record<string, unknown> : {};
}

function m03CheckpointOf(checkpoint: unknown): M03ArchiveCheckpoint | null {
  if (!checkpoint || typeof checkpoint !== "object" || !("m03" in checkpoint)) return null;
  return checkpoint.m03 as M03ArchiveCheckpoint;
}

function prepareM03(input: RunLegacyImportInput) {
  const projection = input.m03Projection;
  if (!projection) return null;
  const reserved = new Set(M03_ARCHIVE_FINANCIAL_SOURCES.flatMap((table) =>
    (projection.rows[table] ?? []).map((row) => m03Cursor(table, encodeURIComponent(m03SourceKey(row, table))))));
  const core = new Map<string, ReturnType<typeof transformLegacyRow>>();
  const vehicleYards = new Map<string, string>();
  const m03Vehicles = [...(projection.rows.veiculos ?? []), ...(input.tables.find((table) => table.name === "veiculos")?.rows ?? [])];
  for (const vehicle of m03Vehicles) {
    if (vehicle.ve_patio == null || vehicle.ve_patio === "") continue;
    const sourceKey = m03SourceKey(vehicle, "veiculos");
    const yardKey = String(vehicle.ve_patio);
    const existing = vehicleYards.get(sourceKey);
    if (existing !== undefined && existing !== yardKey) throw new Error("legacy_m03_yard_conflict");
    vehicleYards.set(sourceKey, yardKey);
  }
  const getKey = (table: LegacyImportTableInput, row: LegacySourceRow) =>
    m03Cursor(table.name, table.keyColumns.map((column) => encodeURIComponent(String(row[column]))).join("|"));
  const includesCoreRow = (table: LegacyImportTableInput, row: LegacySourceRow) => reserved.has(getKey(table, row));
  for (const table of input.tables) {
    const rows = table.rows.filter((row) => includesCoreRow(table, row));
    if (rows.length === 0) continue;
    requireOrganizationMap(input, table);
    const columns = input.columns.filter((column) => column.table === table.name);
    for (const row of rows) {
      const key = getKey(table, row);
      if (core.has(key)) throw new Error("legacy_m03_duplicate_source_key");
      const transformed = transformLegacyRow({
        sourceSystem: input.sourceSystem, table: table.name, keyColumns: table.keyColumns,
        businessDateColumn: table.businessDateColumn, cleanup: table.cleanup, columns,
      }, row);
      core.set(key, { ...transformed, record: { ...transformed.record, branchId: resolveBranchId(row, input.sourceOrganizationMap ?? {}) } });
    }
  }
  const rows = composeM03Archive(input.sourceSystem, projection, core, vehicleYards, input.sourceOrganizationMap ?? {});
  const identity = createHash("sha256").update(JSON.stringify({
    snapshot: input.sourceSnapshot, source: input.sourceSystem, dictionary: input.dictionaryVersion,
    mapVersion: input.sourceOrganizationMapVersion, rows,
  }), "utf8").digest("hex");
  const workRows = composeM03CatalogWork(rows, projection.catalogCriteria);
  const workIdentity = createHash("sha256").update(JSON.stringify({
    archive: identity,
    criteria: workRows.map(({ sourceKey, criteria }) => [sourceKey, criteria]),
  }), "utf8").digest("hex");
  const yardSnapshot = projection.tariffCriteria?.yardSnapshot;
  const patios = input.tables.find((table) => table.name === "patios")?.rows
    ?? (yardSnapshot && yardSnapshot.declaredRows === yardSnapshot.rows.length ? yardSnapshot.rows : []);
  const tariff = composeM03TariffWork(rows, patios, input.sourceOrganizationMap ?? {}, projection.tariffCriteria);
  const tariffIdentity = createHash("sha256").update(JSON.stringify({
    catalog: workIdentity,
    ...tariff.snapshot,
  }), "utf8").digest("hex");
  return { rows, identity, includesCoreRow, workRows, workIdentity, tariff, tariffIdentity };
}
