// B-LEG-M14-03P — serviço da promoção auditada. Regras da decisão (pergunta 12 do M14, decidida na
// recomendação) e do contrato da ação (EXEC/decisoes-propostas/B-LEG-M14-03.md §5):
//  1. só registro RECONHECIDO como processo/veículo antigo (allowlist fail-closed), encerrado e não-teste;
//  2. solicitante com `legacy_archive:promote` + `impound:create` + leitura + tela; OUTRO administrador aprova (a SoD é
//     imposta na decisão da aprovação e REVALIDADA aqui — decided_by ≠ requested_by);
//  3. aprovação vinculada a origem + destino + motivo por hash, uso único, válida por 24 h;
//  4. a execução NUNCA edita o registro histórico: cria processo NOVO no domínio vivo + HistoricalLink;
//  5. efeitos começam na data efetiva aprovada (decided_at), SEM recálculo retroativo: o processo nasce
//     IN_REMOVAL sem entered_at — diária só corre a partir de recepção futura; transporte de obrigação
//     antiga exigiria regra própria do M03 (fora deste bloco);
//  6. evento de abertura é ato de HOJE (não fabrica custódia antiga); auditoria separa ato × fato.
import type { HistoricalRecord } from "@prisma/client";

import {
  canAccessScopedResource,
  resolveActorAccessScope,
  resolveEffectiveActorAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import type { CreateImpoundProcessInput } from "../impound/impound.types.js";
import type { ApprovalService } from "../work-orders/approval.service.js";
import { createDefaultApprovalService } from "../work-orders/approval.service.js";
import { legacyArchivePromotionHash, legacyArchivePromotionMetadata } from "./legacy-archive.audit.js";
import type { LegacyArchiveReadRepository } from "./legacy-archive-prisma.repository.js";
import type { LegacyArchivePromotionRepository, PromotionExecutionResult } from "./legacy-archive-promotion.repository.js";
import {
  LEGACY_PROMOTION_ENTITY_TYPE,
  LegacyArchivePromotionConflictError,
  PROMOTABLE_LEGACY_SOURCES,
  PROMOTION_APPROVAL_HOURS,
  PROMOTION_TARGET_ENTITY_TYPE,
  type LegacyPromotionRequest,
  type LegacyPromotionTarget,
} from "./legacy-archive-promotion.types.js";
import { LegacyArchiveError, legacyArchiveScopeUnavailable } from "./legacy-archive.service.js";

export type LegacyPromotionExecution = {
  readonly processId: string;
  readonly effectiveFrom: Date;
  readonly reused: boolean;
};

export class LegacyArchivePromotionService {
  constructor(
    private readonly readRepository: LegacyArchiveReadRepository,
    private readonly promotionRepository: LegacyArchivePromotionRepository,
    private readonly resolveApprovalService: () => Promise<ApprovalService> = createDefaultApprovalService,
    private readonly accessScopes?: UserAccessScopeReader,
  ) {}

  async requestPromotionApproval(actor: AuthenticatedActor, recordId: string, request: LegacyPromotionRequest) {
    this.assertTenantActor(actor);
    this.assertPromotePermission(actor);
    const record = await this.findPromotableRecord(actor, recordId);
    assertPromotionYard(request.target);
    await this.assertTargetInScope(actor, request.target);
    const approval = await (await this.resolveApprovalService()).request({
      tenantId: actor.tenantId,
      entityType: LEGACY_PROMOTION_ENTITY_TYPE,
      entityId: legacyArchivePromotionHash(recordId, request.motivo, request.target),
      requestedByUserId: actor.userId,
      pendingReason: request.motivo,
    });
    return { approval, recordId: record.id, sourceTable: record.source_table };
  }

  async executePromotion(actor: AuthenticatedActor, recordId: string, approvalId: string, request: LegacyPromotionRequest): Promise<LegacyPromotionExecution> {
    this.assertTenantActor(actor);
    this.assertPromotePermission(actor);
    // Permissões e estado do registro são REVALIDADOS na execução (a aprovação não carrega poder antigo).
    const record = await this.findPromotableRecord(actor, recordId);
    assertPromotionYard(request.target);
    await this.assertTargetInScope(actor, request.target);
    const requestHash = legacyArchivePromotionHash(recordId, request.motivo, request.target);
    const approval = await this.readRepository.findApproval(actor.tenantId, approvalId);
    const validUntil = approval?.decided_at ? new Date(approval.decided_at.getTime() + PROMOTION_APPROVAL_HOURS * 60 * 60 * 1000) : null;
    const expired = Boolean(validUntil && validUntil <= new Date());
    if (
      !approval || !approval.decided_at || approval.entity_type !== LEGACY_PROMOTION_ENTITY_TYPE ||
      approval.entity_id !== requestHash || approval.status !== "approved" ||
      approval.requested_by_user_id !== actor.userId ||
      !approval.decided_by_user_id || approval.decided_by_user_id === actor.userId ||
      !validUntil || expired
    ) {
      await this.recordOutcome(actor, approvalId, record, expired ? "expired" : "denied");
      throw promotionApprovalRequired();
    }
    const effectiveFrom = approval.decided_at;
    const processInput = buildProcessInput(actor, request.target);
    let result: PromotionExecutionResult;
    try {
      result = await this.promotionRepository.executePromotion(actor.tenantId, {
        approvalId,
        actorUserId: actor.userId,
        historicalRecordId: recordId,
        importBatchId: record.import_batch_id,
        effectiveFrom,
        processInput,
        metadata: legacyArchivePromotionMetadata({
          sourceTable: record.source_table,
          historicalRecordId: recordId,
          approvalId,
          targetEntityType: PROMOTION_TARGET_ENTITY_TYPE,
          targetEntityId: null,
          effectiveFrom,
          result: "completed",
        }),
      });
    } catch (error) {
      if (error instanceof LegacyArchivePromotionConflictError) {
        throw new LegacyArchiveError(409, "LEGACY_ARCHIVE_PROMOTION_CONFLICT", "promotion_already_executed", "Este registro já foi promovido por outra solicitação.");
      }
      await this.recordOutcome(actor, approvalId, record, "failed");
      throw error;
    }
    return { processId: result.processId, effectiveFrom, reused: result.reused };
  }

  private async findPromotableRecord(actor: AuthenticatedActor, recordId: string): Promise<HistoricalRecord> {
    const scope = await resolveEffectiveActorAccessScope(this.requireAccessScopes(), actor);
    const branchIds = [...scope.branchIds];
    const record = await this.readRepository.findById(actor.tenantId, recordId, undefined, {
      organizationWide: scope.organizationWide,
      branchIds,
      financialBranchIds: branchIds,
      yardIds: [...scope.yardIds],
    });
    if (!record || record.source_table.startsWith("m04fin__")) throw promotionNotFound();
    if (!(PROMOTABLE_LEGACY_SOURCES as readonly string[]).includes(record.source_table)) {
      throw promotionNotAllowed("source_not_promotable");
    }
    if (record.payload && typeof record.payload === "object" && !Array.isArray(record.payload) && record.payload.ve_apagado === "S") {
      throw promotionNotAllowed("record_deleted");
    }
    if (record.period_state !== "closed") throw promotionNotAllowed("record_not_closed");
    if (record.record_class !== "historical" && record.record_class !== "both") {
      throw promotionNotAllowed("record_class_not_promotable");
    }
    return record;
  }

  // Escopo do ator (B-LEG-M11-04) respeitado como no lançamento normal de processo: perfil/pátio fora
  // do escopo responde o MESMO 404 de inexistente (não vira oráculo de recurso alheio).
  private async assertTargetInScope(actor: AuthenticatedActor, target: LegacyPromotionTarget): Promise<void> {
    if (!await this.promotionRepository.yardExists(actor.tenantId, target.yardId!)) throw promotionNotFound();
    const scope = await resolveActorAccessScope(this.requireAccessScopes(), actor);
    if (!canAccessScopedResource(scope, { yardId: target.yardId, authorityId: target.profileId })) {
      throw promotionNotFound();
    }
  }

  private requireAccessScopes(): UserAccessScopeReader {
    if (!this.accessScopes) throw legacyArchiveScopeUnavailable();
    return this.accessScopes;
  }

  private assertTenantActor(actor: AuthenticatedActor): void {
    if (actor.roles.includes("platform_admin") || actor.roles.includes("super_admin")) {
      throw new LegacyArchiveError(403, "FORBIDDEN", "platform_identity_forbidden", "Acesso não permitido.");
    }
  }

  private assertPromotePermission(actor: AuthenticatedActor): void {
    if (!actor.permissions.includes("legacy_archive:promote")) {
      throw new LegacyArchiveError(403, "FORBIDDEN", "promote_permission_required", "Acesso não permitido.");
    }
    if (!actor.permissions.includes("impound:create")) {
      throw new LegacyArchiveError(403, "FORBIDDEN", "destination_permission_required", "Acesso não permitido.");
    }
  }

  private recordOutcome(actor: AuthenticatedActor, approvalId: string | undefined, record: HistoricalRecord, outcome: "denied" | "expired" | "failed"): Promise<void> {
    return this.promotionRepository.recordPromotionOutcome(actor.tenantId, {
      approvalId,
      actorUserId: actor.userId,
      outcome,
      metadata: legacyArchivePromotionMetadata({
        sourceTable: record.source_table,
        historicalRecordId: record.id,
        approvalId: approvalId ?? null,
        targetEntityType: PROMOTION_TARGET_ENTITY_TYPE,
        targetEntityId: null,
        effectiveFrom: new Date(),
        result: outcome,
      }),
    });
  }
}

// O processo novo nasce IN_REMOVAL e SEM entered_at: nenhum efeito retroativo (diária só a partir de
// recepção futura, ≥ data efetiva aprovada). O evento de abertura usa occurredAt = hoje — a promoção é
// ato de hoje, sem fabricar custódia antiga.
function buildProcessInput(actor: AuthenticatedActor, target: LegacyPromotionTarget): CreateImpoundProcessInput {
  return {
    tenantId: actor.tenantId,
    vehiclePlate: target.vehiclePlate,
    vehicleChassis: target.vehicleChassis,
    vehicleRenavam: target.vehicleRenavam,
    vehicleBrand: target.vehicleBrand,
    vehicleModel: target.vehicleModel,
    vehicleColor: target.vehicleColor,
    vehicleYear: target.vehicleYear,
    vehicleCategory: target.vehicleCategory,
    vehicleTypeId: target.vehicleTypeId,
    vehicleUnidentified: target.vehicleUnidentified,
    unidentifiedReason: target.unidentifiedReason,
    removalDocumentNumber: target.removalDocumentNumber,
    driverName: target.driverName,
    ownerName: target.ownerName,
    yardId: target.yardId,
    profileId: target.profileId,
    originAuthority: target.originAuthority,
    originAgentName: target.originAgentName,
    authorityCaseNumber: target.authorityCaseNumber,
    incidentReportNumber: target.incidentReportNumber,
    legalBasis: target.legalBasis,
    createdBy: actor.userId,
    updatedBy: actor.userId,
    openingEvent: {
      type: "STATUS_CHANGE",
      payload: { from: null, to: "IN_REMOVAL", reason: "legacy_promotion" },
      occurredAt: new Date(),
      actorId: actor.userId,
    },
  };
}

function assertPromotionYard(target: LegacyPromotionTarget): void {
  if (!target.yardId) {
    throw new LegacyArchiveError(422, "LEGACY_ARCHIVE_PROMOTION_NOT_ALLOWED", "promotion_yard_required", "Escolha o pátio.");
  }
}

function promotionNotFound(): LegacyArchiveError {
  return new LegacyArchiveError(404, "LEGACY_ARCHIVE_NOT_FOUND", "not_found", "Registro não encontrado.");
}

function promotionNotAllowed(reason: string): LegacyArchiveError {
  return new LegacyArchiveError(422, "LEGACY_ARCHIVE_PROMOTION_NOT_ALLOWED", reason, "Este registro não pode ser promovido a trabalho.");
}

function promotionApprovalRequired(): LegacyArchiveError {
  return new LegacyArchiveError(403, "LEGACY_ARCHIVE_PROMOTION_APPROVAL_REQUIRED", "approval_required", "A promoção precisa de aprovação válida de outro administrador.");
}

let defaultPromotionService: LegacyArchivePromotionService | undefined;
export async function createDefaultLegacyArchivePromotionService(): Promise<LegacyArchivePromotionService> {
  if (!defaultPromotionService) {
    const [{ prisma }, { RlsUserAccessScopeRepository }, promotionRepositoryModule, readRepositoryModule] = await Promise.all([
      import("../../database/prisma.js"),
      import("../core-saas/repositories/user-access-scope.repository.js"),
      import("./legacy-archive-promotion.repository.js"),
      import("./legacy-archive-prisma.repository.js"),
    ]);
    defaultPromotionService = new LegacyArchivePromotionService(
      new readRepositoryModule.PrismaLegacyArchiveReadRepository(),
      new promotionRepositoryModule.PrismaLegacyArchivePromotionRepository(),
      createDefaultApprovalService,
      new RlsUserAccessScopeRepository(prisma),
    );
  }
  return defaultPromotionService;
}

export function resetLegacyArchivePromotionRuntimeForTests(): void {
  defaultPromotionService = undefined;
}
