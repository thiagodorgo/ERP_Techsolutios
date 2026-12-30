import type { LegacyImportBatch } from "@prisma/client";

import type { AuthenticatedActor as SessionActor } from "../auth/types/auth.types.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { CoreSaasError, type AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "./import-batch.runner.js";
import type { LegacyImportApprovedSource } from "./legacy-import-approved-source.port.js";
import {
  LegacyImportApprovedSourceError,
  legacyImportSnapshotIdentityFields,
  readLegacyImportSourceApproval,
  requireApprovedM01Projection,
} from "./legacy-import-approved-source.js";
import { LegacyImportCountMismatchError } from "./legacy-import-issues.service.js";
import { LegacyImportInProgressError, LegacyImportLeaseLostError } from "./legacy-import-lease.js";
import type { LegacyImportRunInput } from "./legacy-import-run-input.js";
import type { LegacyImportRunOperation } from "./legacy-import-run.routes.js";
import { LegacyImportService } from "./legacy-import.service.js";
import { canCompleteLegacyCriteria } from "./legacy-import-yard-completion-prisma.js";
import { LegacyImportError, type LegacyImportRepository } from "./legacy-import.types.js";
import { projectLegacyImportYardInput } from "./legacy-import-yard-input.js";
import { legacyImportYardRelation } from "./legacy-import-yard-selection.js";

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
  /** Alcance gravado de quem pede; sem injeção, a mesma leitura da trava de área. */
  readonly resolveReach?: (input: { readonly tenantId: string; readonly actorUserId: string }) => Promise<EffectiveUserAccessScope>;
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

    // A carga grava na organização inteira: a recusa vem antes de ler a fonte e é a mesma da trava de área.
    const scope = await requireWholeCompany(actor, dependencies?.resolveReach);

    if (!dependencies?.approvedSource) throw sourceUnavailable();

    const snapshot = await readApprovedInput(dependencies.approvedSource, actor, request, dependencies.readCutoverDate);
    try {
      const target = await dependencies.resolveTarget();
      const existing = await target.findExistingBatch(snapshot);
      if (existing && existing.tenant_id !== actor.tenantId) throw sourceMismatch();

      const runner = new LegacyImportBatchRunner(target.repository);
      const input = existing ? { ...snapshot, existingBatchId: existing.id } : snapshot;
      if (request.dryRun) {
        const tables = await runner.preview(input, { tables: request.tables });
        response.json({ data: { dryRun: true, targetYardLegacyId: request.targetYardLegacyId, tables } });
        return;
      }

      const service = new LegacyImportService(runner);
      const batch = await service.run(actor, input, { tables: request.tables });
      const canComplete = actor.permissions.includes("legacy_import:read")
        && actor.permissions.includes("legacy_import:read_holds")
        && hasCompletableType(batch, actor, scope);
      response.json({ data: {
        dryRun: false,
        ...(canComplete && { completionPath: "/legacy-import/holds?completar=" + encodeURIComponent(batch.id) }),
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

function hasCompletableType(batch: LegacyImportBatch, actor: AuthenticatedActor, scope: Pick<EffectiveUserAccessScope, "organizationWide">) {
  const checkpoint = batch.checkpoint;
  if (!checkpoint || typeof checkpoint !== "object" || Array.isArray(checkpoint)) return false;
  const counts = checkpoint.countsByType;
  if (!Array.isArray(counts)) return false;
  return counts.some((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    if (typeof entry.holdCount !== "number" || entry.holdCount <= 0) return false;
    if (entry.sourceTable === "patios") return canCompleteLegacyCriteria(actor, scope, "yard");
    if (entry.sourceTable === "usuarios") return canCompleteLegacyCriteria(actor, scope, "user");
    return false;
  });
}

async function requireWholeCompany(actor: AuthenticatedActor, resolveReach: LegacyImportRunDependencies["resolveReach"]) {
  let organizationWide: boolean;
  try {
    // Sob demanda: a leitura do alcance abre repositórios de pessoa, e a carga não os alcança ao importar.
    const read = resolveReach ?? (await import("../core-saas/access-scope/user-target-reach.js")).resolveActorReach;
    ({ organizationWide } = await read({ tenantId: actor.tenantId, actorUserId: actor.userId }));
  } catch {
    throw new CoreSaasError(503, "SERVICE_UNAVAILABLE", "access_scope_unavailable", "Não foi possível conferir o seu acesso agora. Tente de novo.");
  }
  if (!organizationWide) {
    throw new CoreSaasError(403, "FORBIDDEN", "area_needs_whole_company", "Esta área ainda não separa por pátio. Só quem vê a empresa inteira entra.");
  }
  return { organizationWide };
}

export async function readApprovedInput(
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
    const m05Projection = approval.m05Projection;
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
      userProjection: approval.userProjection,
      m05Projection: m05Projection && {
        ...m05Projection,
        rows: { patios: snapshot.tables.find(({ name }) => name === "patios")?.rows },
      },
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

function publicRunError(error: unknown): CoreSaasError {
  if (error instanceof CoreSaasError) return error;
  if (error instanceof Error && error.message === "cutover_in_progress") {
    return conflict("cutover_in_progress", "Carga suspensa durante a virada.");
  }
  if (error instanceof Error && error.message === "legacy_user_cutover_replay_divergence") {
    return conflict(error.message, "A ficha mudou desde a decisão da carga. Confira o lote antes de retomar.");
  }
  if (error instanceof Error && error.message === "legacy_user_cutover_replay_unverifiable") {
    return conflict(error.message, "O lote tem registro anterior sem recibo verificável. Confira o lote antes de retomar.");
  }
  if (error instanceof LegacyImportCountMismatchError) {
    const table = legacyImportYardRelation(error.sourceTable) ? error.sourceTable : null;
    return conflict(error.reason, table
      ? `A contagem das origens do lote diverge na tabela ${table}.`
      : "A contagem das origens do lote diverge por tabela.");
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
