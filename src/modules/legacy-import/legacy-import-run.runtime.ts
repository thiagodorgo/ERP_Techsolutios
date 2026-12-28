import type { LegacyImportBatch } from "@prisma/client";

import type { AuthenticatedActor as SessionActor } from "../auth/types/auth.types.js";
import { CoreSaasError, type AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import { LEGACY_CARD_POLICY, screenLegacyImportInput } from "./card-sanitizer.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "./import-batch.runner.js";
import { projectYardCreationPreview } from "./importers/yard-creation.js";
import type { LegacyImportApprovedSource } from "./legacy-import-approved-source.port.js";
import { assertLegacyImportBranch } from "./legacy-import-branch-binding.js";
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
  /** Vínculo autorizado no servidor para a sessão da plataforma. */
  readonly resolvePlatformDestination?: (session: SessionActor) => Promise<string | undefined>;
  readonly resolveTarget: () => Promise<LegacyImportRunTarget>;
};

const identityFields = [
  "sourceSystem", "sourceSnapshot", "extractorVersion", "transformerVersion", "dictionaryVersion", "scope",
] as const;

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

    const snapshot = await readApprovedInput(dependencies.approvedSource, actor, request);
    try {
      const target = await dependencies.resolveTarget();
      const existing = await target.findExistingBatch(snapshot);
      if (existing && existing.tenant_id !== actor.tenantId) throw sourceMismatch();

      if (request.dryRun) {
        const tables = await previewImport(target.repository, snapshot, request, existing);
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
): Promise<RunLegacyImportInput> {
  try {
    const approval = await source.findApproval(actor.tenantId).catch(() => null);
    if (!approval) throw sourceUnavailable();
    if (approval.tenantId !== actor.tenantId || !approval.reference.trim() || !approval.sourceOrganizationMapVersion.trim()) {
      throw sourceMismatch();
    }
    const { reference, tenantId } = approval;
    const snapshot = await source.readSnapshot({ reference, tenantId }).catch(() => null);
    if (!snapshot) throw sourceUnavailable();
    if (snapshot.reference !== reference || snapshot.tenantId !== tenantId ||
        identityFields.some((field) => !approval[field].trim() || snapshot[field] !== approval[field])) {
      throw sourceMismatch();
    }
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
    if (error instanceof Error && error.message === "legacy_import_yard_target_not_found") {
      throw new CoreSaasError(404, "NOT_FOUND", "legacy_import_yard_target_not_found", "Pátio ausente no snapshot aprovado.");
    }
    if (error instanceof Error && /^(legacy_manifest_|legacy_table_count:|legacy_import_yard_key_ambiguous:)/.test(error.message)) {
      throw sourceMismatch();
    }
    throw sourceUnavailable();
  }
}

async function previewImport(
  repository: LegacyImportRepository,
  snapshot: RunLegacyImportInput,
  request: LegacyImportRunInput,
  existing: LegacyImportBatch | null,
) {
  const { input } = prepareLegacyImportYardWork(snapshot, request.targetYardLegacyId, request.tables, existing);
  const screened = screenLegacyImportInput(input, LEGACY_CARD_POLICY);
  await assertLegacyImportBranch(repository, snapshot.tenantId, snapshot.sourceOrganizationMap);
  return screened.tables.map((table) => {
    if (table.name === "patios" && screened.yardProjection) {
      return projectYardCreationPreview({
        patios: table.rows,
        validatedBranchByCompany: new Map(Object.entries(screened.sourceOrganizationMap ?? {})),
        criteriaByCompany: screened.yardProjection.criteriaByCompany,
      });
    }

    const columns = screened.columns.filter(({ table: name }) => name === table.name);
    const holds = table.rows.flatMap((row) => {
      const { issues } = transformLegacyRow({
        table: table.name, keyColumns: table.keyColumns, cleanup: table.cleanup,
        businessDateColumn: table.businessDateColumn, columns, sourceSystem: screened.sourceSystem,
      }, row);
      const missing = issues.filter(({ severity }) => severity !== "info");
      return missing.length ? [{
        sourceKeyRef: missing[0].sourceKeyRef,
        issueCodes: [...new Set(missing.map(({ issueCode }) => issueCode))],
      }] : [];
    });
    return {
      sourceTable: table.name, sourceCount: table.rows.length,
      wouldArchiveCount: table.rows.length - holds.length, holdCount: holds.length, holds,
    };
  });
}

function publicRunError(error: unknown): CoreSaasError {
  if (error instanceof CoreSaasError) return error;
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
