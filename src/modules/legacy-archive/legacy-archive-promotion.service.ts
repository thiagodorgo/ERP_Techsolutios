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
  type EffectiveUserAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import type { CreateImpoundProcessInput } from "../impound/impound.types.js";
import type { M01VehicleDecision, M01VehicleRow } from "../legacy-import/contracts/m01-load-contract.js";
import type { ApprovalService } from "../work-orders/approval.service.js";
import { createDefaultApprovalService } from "../work-orders/approval.service.js";
import type { ApprovalActorContext, OperationalApproval } from "../work-orders/approval.types.js";
import { canAuthorizeLegacyArchiveInclusionApproval } from "./legacy-archive-inclusion-approval.js";
import { decideM01InclusionEligibility } from "./legacy-archive-inclusion-eligibility.js";
import {
  legacyArchiveInclusionApprovalReference,
  legacyArchiveInclusionHash,
  legacyArchivePromotionHash,
  legacyArchivePromotionMetadata,
  readLegacyArchiveInclusionApprovalReference,
} from "./legacy-archive.audit.js";
import type { LegacyArchiveReadRepository } from "./legacy-archive-prisma.repository.js";
import type {
  LegacyArchiveInclusionContext,
  LegacyArchiveInclusionContextReader,
  LegacyArchiveInclusionFactsReader,
  LegacyArchiveInclusionRepository,
  LegacyArchivePromotionRepository,
  PromotionExecutionResult,
} from "./legacy-archive-promotion.repository.js";
import {
  IncludeInYardIdentityConflictError,
  LEGACY_PROMOTION_ENTITY_TYPE,
  LegacyArchiveInclusionExecutionError,
  LegacyArchivePromotionConflictError,
  PROMOTABLE_LEGACY_SOURCES,
  PROMOTION_APPROVAL_HOURS,
  PROMOTION_TARGET_ENTITY_TYPE,
  type LegacyIncludeInYardRequest,
  type LegacyPromotionRequest,
  type LegacyPromotionTarget,
} from "./legacy-archive-promotion.types.js";
import { parseIncludeInYardEntryDate, parseLegacyInclusionFields } from "./legacy-archive-promotion.validators.js";
import { LegacyArchiveError, legacyArchiveScopeUnavailable } from "./legacy-archive.service.js";

export type LegacyPromotionExecution = {
  readonly processId: string;
  readonly effectiveFrom: Date;
  readonly reused: boolean;
};

/**
 * F6 (B-GRV-CARGA-EXCLUIDOS) — portas injetadas da inclusão: os FATOS do servidor que alimentam a
 * autorização canônica e o leitor do contexto M01 que permite recalcular a decisão da carga sobre a
 * ficha do arquivo (plano :457). Sem o leitor de contexto, a inclusão responde 503 (fail-closed) e a
 * promoção comum segue exatamente o caminho de hoje.
 */
export type LegacyArchiveInclusionSupport = {
  readonly facts: LegacyArchiveInclusionFactsReader;
  readonly context?: LegacyArchiveInclusionContextReader;
};

export class LegacyArchivePromotionService {
  constructor(
    private readonly readRepository: LegacyArchiveReadRepository,
    private readonly promotionRepository: LegacyArchivePromotionRepository,
    private readonly resolveApprovalService: () => Promise<ApprovalService> = createDefaultApprovalService,
    private readonly accessScopes?: UserAccessScopeReader,
    private readonly inclusionSupport?: LegacyArchiveInclusionSupport,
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

  // ── F6 · incluir no pátio (B-GRV-CARGA-EXCLUIDOS, plano :455–461) ─────────────────────────────────
  // Pedido e execução da inclusão nas MESMAS rotas da promoção (o modo vai no corpo). A elegibilidade
  // não confia na pendência: recalcula `decideM01VehicleRow` sobre a ficha do arquivo (exige `excluded`
  // ou `hold`, menos teste e leiloado). A aprovação é vinculada ao pedido pelo hash que distingue o
  // modo e todos os campos aprovados; a execução revalida as quatro chaves, o prazo, o escopo e a
  // integridade, passa pela autorização canônica (outro administrador; administrador único só com a
  // contagem de administradores ATIVOS da organização inteira, antes do filtro de pátio —
  // decisoes-dono.md:2683) e chama a porta atômica já escrita no repositório.

  async requestInclusionApproval(actor: AuthenticatedActor, recordId: string, body: Record<string, unknown>) {
    this.assertTenantActor(actor);
    this.assertInclusionPermissions(actor);
    const { record, scope } = await this.findIncludableRecord(actor, recordId);
    const request = await this.parseInclusionBody(actor, scope, body);
    const approval = await (await this.resolveApprovalService()).request({
      tenantId: actor.tenantId,
      entityType: LEGACY_PROMOTION_ENTITY_TYPE,
      entityId: legacyArchiveInclusionApprovalReference(recordId, request),
      requestedByUserId: actor.userId,
      pendingReason: request.motivo,
    });
    return { approval, recordId: record.id, sourceTable: record.source_table };
  }

  async canSelfApproveInclusion(actor: ApprovalActorContext, approval: OperationalApproval): Promise<boolean> {
    const target = readLegacyArchiveInclusionApprovalReference(approval.entityId);
    if (
      !target || approval.entityType !== LEGACY_PROMOTION_ENTITY_TYPE || approval.tenantId !== actor.tenantId ||
      approval.requestedByUserId !== actor.userId || approval.status !== "pending_approval" ||
      !approval.pendingReason.trim() ||
      approval.requestedAt.getTime() + PROMOTION_APPROVAL_HOURS * 60 * 60 * 1000 <= Date.now()
    ) return false;

    const archiveActor = { ...actor, explicitPermissions: true };
    try {
      this.assertTenantActor(archiveActor);
      this.assertInclusionPermissions(archiveActor);
      const { scope } = await this.findIncludableRecord(archiveActor, target.recordId);
      if (!canAccessScopedResource(scope, { yardId: target.yardId, authorityId: target.profileId })) return false;
      const facts = this.requireInclusionFacts();
      const yardTimeZone = await facts.findTargetYardTimezone(actor.tenantId, target.yardId, target.profileId);
      const activeAdmins = new Set(await facts.listActiveOrganizationAdminIds(actor.tenantId));
      return yardTimeZone !== null && activeAdmins.size === 1 && activeAdmins.has(actor.userId);
    } catch (error) {
      if (error instanceof LegacyArchiveError && (error.statusCode === 403 || error.statusCode === 404 || error.statusCode === 422)) return false;
      throw error;
    }
  }

  async executeInclusion(actor: AuthenticatedActor, recordId: string, approvalId: string, body: Record<string, unknown>): Promise<LegacyPromotionExecution> {
    this.assertTenantActor(actor);
    this.assertInclusionPermissions(actor);
    // Permissões, elegibilidade e estado do registro são REVALIDADOS na execução (a aprovação não
    // carrega poder antigo): a decisão recalculada é a mesma que a porta atômica recebe.
    const { record, decision, context, scope } = await this.findIncludableRecord(actor, recordId);
    const request = await this.parseInclusionBody(actor, scope, body);
    const requestHash = legacyArchiveInclusionHash(recordId, request);
    const approval = await this.readRepository.findApproval(actor.tenantId, approvalId);
    const validUntil = approval?.decided_at ? new Date(approval.decided_at.getTime() + PROMOTION_APPROVAL_HOURS * 60 * 60 * 1000) : null;
    const expired = Boolean(validUntil && validUntil <= new Date());
    if (
      !approval || !approval.decided_at || approval.entity_type !== LEGACY_PROMOTION_ENTITY_TYPE ||
      approval.status !== "approved" || approval.requested_by_user_id !== actor.userId ||
      !validUntil || expired
    ) {
      await this.recordOutcome(actor, approvalId, record, expired ? "expired" : "denied");
      throw promotionApprovalRequired();
    }
    // Autorização canônica sobre FATOS DO SERVIDOR (legacy-archive-inclusion-approval.ts:22).
    const facts = this.requireInclusionFacts();
    const activeOrganizationAdminIds = new Set(await facts.listActiveOrganizationAdminIds(actor.tenantId));
    const approverUserId = approval.decided_by_user_id ?? "";
    const approverInScope = activeOrganizationAdminIds.has(approverUserId) &&
      await this.approverCanAccessInclusion(actor.tenantId, approverUserId, recordId, request.target);
    const completedHash = await facts.findCompletedInclusionHash(actor.tenantId, approvalId);
    const authorized = canAuthorizeLegacyArchiveInclusionApproval({
      mode: request.mode,
      requesterUserId: approval.requested_by_user_id,
      approverUserId,
      activeOrganizationAdminIds,
      // Medido ANTES daqui: findIncludableRecord recalculou a decisão da carga e recusou o inelegível.
      requesterEligible: true,
      approverInScope,
      reason: request.motivo,
      approvalWithinDeadline: !expired,
      approvalIntegrityVerified: approval.entity_id === legacyArchiveInclusionApprovalReference(recordId, request),
      // Uso único: sem ato concluído, ou replay do MESMO pedido (a porta devolve o mesmo processo);
      // aprovação consumida por pedido diferente é recusada (o vínculo do hash já difere acima).
      approvalUnused: completedHash === null || completedHash === requestHash,
      // Invariantes do fluxo ligadas na porta atômica: o processo nasce em RECEPTION sem vaga e a
      // custódia só vem com a vistoria de chegada com fotos; a auditoria é gravada na mesma transação.
      photoInspectionRequiredBeforeCustody: true,
      auditTrailRequired: true,
    });
    if (!authorized) {
      await this.recordOutcome(actor, approvalId, record, "denied");
      throw promotionApprovalRequired();
    }
    const effectiveFrom = approval.decided_at;
    let result: PromotionExecutionResult;
    try {
      result = await this.requireInclusionRepository().executeInclusion(actor.tenantId, {
        historicalRecordId: recordId,
        request,
        decision,
        approval: {
          id: approvalId,
          requesterUserId: approval.requested_by_user_id,
          approverUserId,
          decidedAt: effectiveFrom,
        },
        actorScope: scope,
        projectionContext: context.projectionContext,
      });
    } catch (error) {
      if (error instanceof LegacyArchivePromotionConflictError) {
        throw new LegacyArchiveError(409, "LEGACY_ARCHIVE_PROMOTION_CONFLICT", "promotion_already_executed", "Este registro já foi promovido por outra solicitação.");
      }
      if (error instanceof IncludeInYardIdentityConflictError) {
        await this.recordOutcome(actor, approvalId, record, "failed");
        throw new LegacyArchiveError(
          409,
          "LEGACY_ARCHIVE_INCLUSION_CONFLICT",
          error.reason,
          error.processId
            ? "Já existe um processo aberto com a mesma placa ou chassi no pátio."
            : "Já existe um processo aberto com a mesma placa ou chassi.",
        );
      }
      if (error instanceof LegacyArchiveInclusionExecutionError) {
        await this.recordOutcome(actor, approvalId, record, "failed");
        throw inclusionExecutionTranslated(error);
      }
      await this.recordOutcome(actor, approvalId, record, "failed");
      throw error;
    }
    return { processId: result.processId, effectiveFrom, reused: result.reused };
  }

  // Quatro chaves do plano :322 na solicitação E na execução (a rota também as exige; aqui é a
  // revalidação de defesa em profundidade — a aprovação não carrega poder antigo).
  private assertInclusionPermissions(actor: AuthenticatedActor): void {
    this.assertPromotePermission(actor);
    for (const key of ["legacy_archive:read", "legacy_archive:read_yard"] as const) {
      if (!actor.permissions.includes(key)) {
        throw new LegacyArchiveError(403, "FORBIDDEN", "archive_read_permission_required", "Acesso não permitido.");
      }
    }
  }

  private async findIncludableRecord(
    actor: AuthenticatedActor,
    recordId: string,
  ): Promise<{
    readonly record: HistoricalRecord;
    readonly decision: M01VehicleDecision;
    readonly context: LegacyArchiveInclusionContext;
    readonly scope: EffectiveUserAccessScope;
  }> {
    const scope = await resolveEffectiveActorAccessScope(this.requireAccessScopes(), actor);
    const record = await this.findScopedRecord(actor.tenantId, recordId, scope);
    if (!record || record.source_table.startsWith("m04fin__")) throw promotionNotFound();
    if (!(PROMOTABLE_LEGACY_SOURCES as readonly string[]).includes(record.source_table)) {
      throw promotionNotAllowed("source_not_promotable");
    }
    // A inclusão só existe para a ficha da carga (veiculos@2): o mesmo 404 do repositório para esquema
    // diferente — detalhe interno de esquema não vira oráculo.
    if (record.payload_schema_version !== "veiculos@2") throw promotionNotFound();
    const context = await this.requireInclusionContext().load(actor.tenantId, record);
    const eligibility = decideM01InclusionEligibility(m01RowFromRecord(record), {
      actorTenantId: actor.tenantId,
      ...context.decisionContext,
    });
    if (!eligibility.eligible) throw promotionNotAllowed(eligibility.reason);
    return { record, decision: eligibility.decision, context, scope };
  }

  private async parseInclusionBody(
    actor: AuthenticatedActor,
    scope: EffectiveUserAccessScope,
    body: Record<string, unknown>,
  ): Promise<LegacyIncludeInYardRequest> {
    const fields = parseLegacyInclusionFields(body);
    const { yardId, profileId } = fields.target;
    if (!canAccessScopedResource(scope, { yardId, authorityId: profileId })) throw promotionNotFound();
    const yardTimeZone = await this.requireInclusionFacts().findTargetYardTimezone(actor.tenantId, yardId, profileId);
    if (yardTimeZone === null) throw promotionNotFound();
    return { ...fields, entryDate: parseIncludeInYardEntryDate(body.entry_date, yardTimeZone) };
  }

  private async approverCanAccessInclusion(
    tenantId: string,
    userId: string,
    recordId: string,
    target: LegacyIncludeInYardRequest["target"],
  ): Promise<boolean> {
    const scope = await resolveEffectiveActorAccessScope(this.requireAccessScopes(), { tenantId, userId });
    return canAccessScopedResource(scope, { yardId: target.yardId, authorityId: target.profileId }) &&
      Boolean(await this.findScopedRecord(tenantId, recordId, scope));
  }

  private findScopedRecord(tenantId: string, recordId: string, scope: EffectiveUserAccessScope) {
    const branchIds = [...scope.branchIds];
    return this.readRepository.findById(tenantId, recordId, undefined, {
      organizationWide: scope.organizationWide,
      branchIds,
      financialBranchIds: branchIds,
      yardIds: [...scope.yardIds],
    });
  }

  private requireInclusionFacts(): LegacyArchiveInclusionFactsReader {
    if (!this.inclusionSupport) throw inclusionCompositionUnavailable();
    return this.inclusionSupport.facts;
  }

  private requireInclusionContext(): LegacyArchiveInclusionContextReader {
    if (!this.inclusionSupport?.context) throw inclusionCompositionUnavailable();
    return this.inclusionSupport.context;
  }

  private requireInclusionRepository(): LegacyArchiveInclusionRepository {
    const candidate = this.promotionRepository as Partial<LegacyArchiveInclusionRepository>;
    if (typeof candidate.executeInclusion !== "function") throw inclusionCompositionUnavailable();
    return candidate as LegacyArchiveInclusionRepository;
  }

  private async findPromotableRecord(actor: AuthenticatedActor, recordId: string): Promise<HistoricalRecord> {
    const scope = await resolveEffectiveActorAccessScope(this.requireAccessScopes(), actor);
    const record = await this.findScopedRecord(actor.tenantId, recordId, scope);
    if (!record || record.source_table.startsWith("m04fin__")) throw promotionNotFound();
    if (!(PROMOTABLE_LEGACY_SOURCES as readonly string[]).includes(record.source_table)) {
      throw promotionNotAllowed("source_not_promotable");
    }
    if (await this.isIncludableArchiveRecord(actor, record)) throw promotionNotAllowed("use_include_in_yard");
    if (record.payload && typeof record.payload === "object" && !Array.isArray(record.payload) && record.payload.ve_apagado === "S") {
      throw promotionNotAllowed("record_deleted");
    }
    if (record.period_state !== "closed") throw promotionNotAllowed("record_not_closed");
    if (record.record_class !== "historical" && record.record_class !== "both") {
      throw promotionNotAllowed("record_class_not_promotable");
    }
    return record;
  }

  // A ficha pode estar marcada como encerrada e ainda assim ter ficado em espera na carga.
  private async isIncludableArchiveRecord(actor: AuthenticatedActor, record: HistoricalRecord): Promise<boolean> {
    if (record.source_table !== "veiculos" || record.payload_schema_version !== "veiculos@2") return false;
    const context = this.inclusionSupport?.context;
    if (!context) return false;
    try {
      const loaded = await context.load(actor.tenantId, record);
      return decideM01InclusionEligibility(m01RowFromRecord(record), {
        actorTenantId: actor.tenantId,
        ...loaded.decisionContext,
      }).eligible;
    } catch {
      // Sem contexto disponível preserva-se o motivo original da recusa (comportamento de hoje).
      return false;
    }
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// A decisão da carga é RECALCULADA sobre a ficha do arquivo com o mesmo mapeamento de campos do
// projetor (m01-projection.ts, `planM01Projection`): a elegibilidade da F6 não confia na pendência.
function m01RowFromRecord(record: HistoricalRecord): M01VehicleRow {
  const payload = isRecord(record.payload) ? record.payload : {};
  return {
    sourceKey: record.source_key,
    status: payload.ve_status,
    deletionMark: payload.ve_apagado,
    confirmed: payload.ve_confirmado,
    entryDate: payload.ve_data_entrada,
    entryTime: payload.ve_hora_entrada,
    exitDate: payload.ve_data_saida,
    yardKey: payload.ve_patio,
    companyKey: payload.ve_empresa,
  };
}

function inclusionCompositionUnavailable(): LegacyArchiveError {
  return new LegacyArchiveError(503, "LEGACY_ARCHIVE_UNAVAILABLE", "inclusion_composition_unavailable", "Inclusão temporariamente indisponível.");
}

function inclusionExecutionTranslated(error: LegacyArchiveInclusionExecutionError): LegacyArchiveError {
  switch (error.reason) {
    case "not_found":
      return promotionNotFound();
    case "inclusion_pending_issue_changed":
      return new LegacyArchiveError(409, "LEGACY_ARCHIVE_INCLUSION_CONFLICT", error.reason, "A pendência desta ficha mudou; confira a lista antes de incluir.");
    case "not_includable":
      return promotionNotAllowed(error.reason);
    case "invalid_profile_regime":
      return new LegacyArchiveError(422, "LEGACY_ARCHIVE_PROMOTION_NOT_ALLOWED", error.reason, "O perfil escolhido não tem regime de liberação válido.");
  }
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
    const promotionRepository = new promotionRepositoryModule.PrismaLegacyArchivePromotionRepository();
    defaultPromotionService = new LegacyArchivePromotionService(
      new readRepositoryModule.PrismaLegacyArchiveReadRepository(),
      promotionRepository,
      createDefaultApprovalService,
      new RlsUserAccessScopeRepository(prisma),
      // Os FATOS da inclusão vêm do mesmo repositório Prisma. O leitor do CONTEXTO M01 (mapa de
      // estados, de-para de pátio/filial, pátios de teste e teto da virada) é composição do montador
      // do bloco: sem ele a inclusão responde 503 fail-closed e a promoção comum não muda.
      { facts: promotionRepository },
    );
  }
  return defaultPromotionService;
}

export function resetLegacyArchivePromotionRuntimeForTests(): void {
  defaultPromotionService = undefined;
}
