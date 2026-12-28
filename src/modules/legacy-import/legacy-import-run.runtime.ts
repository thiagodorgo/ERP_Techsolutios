import type { LegacyImportBatch } from "@prisma/client";

import type { AuthenticatedActor as SessionActor } from "../auth/types/auth.types.js";
import { CoreSaasError, type AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import { LEGACY_CARD_POLICY, screenLegacyImportInput } from "./card-sanitizer.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "./import-batch.runner.js";
import { projectYardCreationPreview } from "./importers/yard-creation.js";
import type { LegacyImportApprovedSource } from "./legacy-import-approved-source.port.js";
import {
  LegacyImportApprovedSourceError,
  legacyImportSnapshotIdentityFields,
  readLegacyImportSourceApproval,
  requireApprovedM01Projection,
} from "./legacy-import-approved-source.js";
import { assertLegacyImportBranch } from "./legacy-import-branch-binding.js";
import { LegacyImportCountMismatchError, reconcileLegacyImportCountsByType } from "./legacy-import-issues.service.js";
import { LegacyImportInProgressError, LegacyImportLeaseLostError } from "./legacy-import-lease.js";
import type { LegacyImportRunInput } from "./legacy-import-run-input.js";
import type { LegacyImportRunOperation } from "./legacy-import-run.routes.js";
import { LegacyImportService } from "./legacy-import.service.js";
import { LegacyImportError, type LegacyImportRepository } from "./legacy-import.types.js";
import { prepareLegacyImportYardWork, projectLegacyImportYardInput } from "./legacy-import-yard-input.js";
import { transformLegacyRow } from "./legacy-row.transformer.js";

export type LegacyImportRunTarget = {
  readonly repository: LegacyImportRepository;
  findExistingBatch(input: RunLegacyImportInput): Promise<LegacyImportBatch | null>;
};

export type LegacyImportRunDependencies = {
  readonly approvedSource?: LegacyImportApprovedSource;
  readonly readCutoverDate?: () => string | undefined;
  /** Vínculo autorizado no servidor para a sessão da plataforma. */
  readonly resolvePlatformDestination?: (session: SessionActor) => Promise<string | undefined>;
  readonly resolveTarget: () => Promise<LegacyImportRunTarget>;
};

export function createLegacyImportRunOperation(dependencies?: LegacyImportRunDependencies): LegacyImportRunOperation {
  return async (actor, request, response, session) => {
    const platform = actor.roles.includes("platform_admin") && actor.permissions.includes("platform:legacy-import:run");
    if (platform) {
      const destination = await dependencies?.resolvePlatformDestination?.(session);
      if (!destination || destination === "platform" || destination !== actor.tenantId) {
        throw conflict("legacy_import_destination_required", "Vincule a sessão da plataforma à organização de destino.");
      }
    }

    if (!dependencies?.approvedSource) throw sourceUnavailable();

    const snapshot = await readApprovedInput(dependencies.approvedSource, actor, request, dependencies.readCutoverDate);
    try {
      const target = await dependencies.resolveTarget();
      const existing = await target.findExistingBatch(snapshot);
      if (existing && existing.tenant_id !== actor.tenantId) throw sourceMismatch();

      const { input } = prepareLegacyImportYardWork(snapshot, request.targetYardLegacyId, request.tables, existing);
      const screened = screenLegacyImportInput(input, LEGACY_CARD_POLICY);
      // Confere as origens do acervo antes do runner abrir lote ou lease.
      const archivePreview = previewArchiveTables(screened);
      if (request.dryRun) {
        await assertLegacyImportBranch(target.repository, snapshot.tenantId, snapshot.sourceOrganizationMap);
        const tables = previewImport(screened, archivePreview);
        response.json({ data: { dryRun: true, targetYardLegacyId: request.targetYardLegacyId, tables } });
        return;
      }

      const service = new LegacyImportService(new LegacyImportBatchRunner(target.repository));
      const batch = await service.run(
        actor,
        existing ? { ...snapshot, existingBatchId: existing.id } : snapshot,
        { tables: request.tables },
      );
      response.json({ data: {
        dryRun: false,
        targetYardLegacyId: request.targetYardLegacyId,
        batchId: batch.id,
        state: batch.state,
        rowsRead: String(batch.rows_read),
        rowsWritten: String(batch.rows_written),
        rowsHeld: String(batch.rows_held),
        rowsSkippedStructureOnly: String(batch.rows_skipped_structure_only),
      } });
    } catch (error) {
      throw publicRunError(error);
    }
  };
}

async function readApprovedInput(
  source: LegacyImportApprovedSource,
  actor: AuthenticatedActor,
  request: LegacyImportRunInput,
  readCutoverDate?: () => string | undefined,
): Promise<RunLegacyImportInput> {
  try {
    const approval = await readLegacyImportSourceApproval(source, actor.tenantId);
    const { reference, tenantId } = approval;
    const snapshot = await source.readSnapshot({ reference, tenantId }).catch(() => null);
    if (!snapshot) throw sourceUnavailable();
    if (snapshot.reference !== reference || snapshot.tenantId !== tenantId ||
        legacyImportSnapshotIdentityFields.some((field) => snapshot[field] !== approval[field])) {
      throw sourceMismatch();
    }
    // O recorte do pátio confere o contrato aprovado sem disparar a projeção M01 integral.
    if (approval.m01Projection !== undefined) requireApprovedM01Projection(approval.m01Projection, readCutoverDate?.());
    const input: RunLegacyImportInput = {
      tenantId,
      sourceSystem: approval.sourceSystem,
      sourceSnapshot: approval.sourceSnapshot,
      extractorVersion: approval.extractorVersion,
      transformerVersion: approval.transformerVersion,
      dictionaryVersion: approval.dictionaryVersion,
      scope: approval.scope,
      sourceOrganizationMapVersion: approval.sourceOrganizationMapVersion,
      sourceOrganizationMap: approval.sourceOrganizationMap,
      yardProjection: approval.yardProjection,
      actorUserId: actor.userId,
      targetYardLegacyId: request.targetYardLegacyId,
      tables: snapshot.tables,
      columns: snapshot.columns,
      manifest: snapshot.manifest,
    };
    // Confere o manifesto completo e a existência do pátio antes de resolver o alvo da carga.
    projectLegacyImportYardInput(input, { ...request, tables: [] });
    return input;
  } catch (error) {
    if (error instanceof CoreSaasError) throw error;
    if (error instanceof LegacyImportApprovedSourceError) {
      throw error.reason === "source_unavailable" ? sourceUnavailable() : sourceMismatch();
    }
    if (error instanceof Error && error.message === "legacy_import_yard_target_not_found") {
      throw new CoreSaasError(404, "NOT_FOUND", "legacy_import_yard_target_not_found", "Pátio ausente no snapshot aprovado.");
    }
    if (error instanceof Error && /^(legacy_manifest_|legacy_table_count:|legacy_import_yard_key_ambiguous:)/.test(error.message)) {
      throw sourceMismatch();
    }
    throw sourceUnavailable();
  }
}

function previewImport(input: RunLegacyImportInput, archivePreview: ReturnType<typeof previewArchiveTables>) {
  const patios = input.tables.find(({ name }) => name === "patios");
  const yardPreview = patios && input.yardProjection && projectYardCreationPreview({
    patios: patios.rows,
    validatedBranchByCompany: new Map(Object.entries(input.sourceOrganizationMap ?? {})),
    criteriaByCompany: input.yardProjection.criteriaByCompany,
  });
  return input.tables.map(({ name }) => name === "patios" && yardPreview ? yardPreview : archivePreview.get(name)!);
}

function previewArchiveTables(input: RunLegacyImportInput) {
  const archiveTables = input.tables.filter(({ name }) => name !== "patios" || !input.yardProjection);
  return new Map(archiveTables.map((table) => {
    const sourceTable = table.name;
    const columns = input.columns.filter(({ table: name }) => name === sourceTable);
    const rows = table.rows.map((row) => {
      const { record, issues } = transformLegacyRow({
        table: table.name, keyColumns: table.keyColumns, cleanup: table.cleanup,
        businessDateColumn: table.businessDateColumn, columns, sourceSystem: input.sourceSystem,
      }, row);
      return { sourceKey: record.sourceKey, holds: issues.filter(({ severity }) => severity !== "info") };
    });
    const [counts] = reconcileLegacyImportCountsByType(
      [{ sourceTable, sourceKeys: rows.map(({ sourceKey }) => sourceKey) }],
      rows.map(({ sourceKey, holds }) => ({ sourceTable, sourceKey, disposition: holds.length ? "held" : "entered" })),
    );
    const holds = rows.flatMap(({ holds }) => holds.length ? [{
      sourceKeyRef: holds[0].sourceKeyRef,
      issueCodes: [...new Set(holds.map(({ issueCode }) => issueCode))],
    }] : []);
    return [sourceTable, {
      sourceTable, sourceCount: counts.sourceCount, wouldArchiveCount: counts.wouldCreateCount, holdCount: counts.holdCount, holds,
    }] as const;
  }));
}

function publicRunError(error: unknown): CoreSaasError {
  if (error instanceof CoreSaasError) return error;
  if (error instanceof LegacyImportCountMismatchError) {
    return conflict(error.reason, "A contagem das origens do lote diverge por tabela.");
  }
  if (error instanceof LegacyImportInProgressError || error instanceof LegacyImportLeaseLostError) {
    return conflict("legacy_import_in_progress", "A carga está em andamento. Tente novamente.");
  }
  if ((error instanceof LegacyImportError && error.code === "legacy_import_checkpoint_identity_mismatch") ||
      (error instanceof Error && error.message.startsWith("legacy_import_checkpoint_identity_mismatch:"))) {
    return conflict("legacy_import_selection_conflict", "A seleção diverge do lote existente.");
  }
  if (error instanceof Error && /^(legacy_import_yard_table_not_found:|legacy_import_yard_table_unsupported:)/.test(error.message)) {
    return new CoreSaasError(400, "BAD_REQUEST", "legacy_import_tables_invalid", "Seleção de tabelas inválida.");
  }
  if (error instanceof Error && /^(legacy_import_(branch_|invalid_branch_id|decision_required)|legacy_table_plan_missing:)/.test(error.message)) {
    return sourceMismatch();
  }
  return new CoreSaasError(500, "INTERNAL_SERVER_ERROR", "legacy_import_run_failed", "A carga não foi concluída.");
}

function conflict(reason: string, message: string): CoreSaasError {
  return new CoreSaasError(409, "CONFLICT", reason, message);
}

function sourceMismatch(): CoreSaasError {
  return conflict("legacy_import_source_mismatch", "A fonte diverge da aprovação da carga.");
}

function sourceUnavailable(): CoreSaasError {
  return new CoreSaasError(503, "SERVICE_UNAVAILABLE", "legacy_import_source_unavailable", "Fonte aprovada indisponível.");
}
