import {
  canAccessRequiredYard,
  resolveActorAccessScope,
  resolveUserAccessScope,
  type EffectiveUserAccessScope,
} from "../core-saas/access-scope/user-access-scope.js";
import { resolveActorReach } from "../core-saas/access-scope/user-target-reach.js";
import { createDefaultUserAccessScopeStore } from "../core-saas/services/user-access-scope.service.js";
import {
  checklistApplicabilityIncompleteError,
  checklistApplicabilityOrganizationScopeError,
  checklistApplicabilityRuleNotFoundError,
  checklistApplicabilityYardNotFoundError,
  type ChecklistApplicabilityRole,
  type ChecklistApplicabilityRule,
  type UpdateChecklistApplicabilityRuleInput,
} from "./applicability/checklist-applicability.types.js";
import type { DeclaredApplicabilityRule, WorkOrderRunPhase } from "./checklist.repository.js";
import { createHash, randomUUID } from "node:crypto";

import { env } from "../../config/env.js";
import { publishDomainEvent } from "../../infra/events/domain-event.publisher.js";
import { UploadGateError, uploadGateStatus, verifyUploadContent } from "../evidence/upload-gate.js";
import {
  deleteStoredChecklistAttachmentFile,
  getChecklistAttachmentStorageConfig,
  resolveChecklistAttachmentDownload,
  saveChecklistAttachmentFile,
  type ChecklistAttachmentDownload,
  type ChecklistAttachmentUpload,
} from "./checklist-attachment.storage.js";
import { CHECKLIST_AUDIT_ACTIONS } from "./checklist.audit.js";
import { CHECKLIST_COMPONENT_CATALOG } from "./checklist.components.js";
import { buildChecklistSnapshot } from "./checklist.dto.js";
import type {
  JsonRecord,
  ChecklistAcknowledgement,
  ChecklistAttachment,
  ChecklistMarker,
  ChecklistRun,
  ChecklistRunAnswer,
  ChecklistRunRole,
  ChecklistTemplate,
  ChecklistTemplateComponent,
} from "./checklist.types.js";
import { allowsCollectionWeb, ChecklistError, isCollectionExceptionRun } from "./checklist.types.js";
import { collectionInstrument, isCollectionInspection, isSupplementalInstrument } from "./collection-instruments.js";
import {
  assertChecklistRunFieldWritable,
  assertChecklistRunMutable,
  assertChecklistRunStatusTransition,
} from "./checklist.run-lifecycle.js";
import {
  COLLECTION_START_KEY_PREFIX,
  ChecklistTemplateInUseError,
  ChecklistTemplateStaleError,
  collectionActionConflictError,
  InMemoryChecklistRepository,
  type AfterRunInserted,
  type ChecklistRepository,
  type CollectionMobileAction,
  type RepositoryRunDetails,
} from "./checklist.repository.js";
import type { WorkOrderService } from "../work-orders/work-order.service.js";
import {
  actorMutatesAssignedOnly,
  actorReadsAssignedOnly,
  isPreviouslyAssignedRefusal,
  WORK_ORDER_MUTATION_SCOPE,
  WorkOrderError,
  type WorkOrderActorContext,
} from "../work-orders/work-order.types.js";
import type {
  CompleteChecklistRunInput,
  CreateChecklistAcknowledgementInput,
  CreateChecklistAttachmentInput,
  CreateChecklistMarkerInput,
  CreateChecklistRunInput,
  CreateChecklistTemplateInput,
  RegisterDivergenceInput,
  ReopenChecklistRunInput,
  UpdateChecklistRunInput,
  UpdateChecklistTemplateInput,
} from "./checklist.validator.js";
import { assertChecklistSignatureAnswer, assertChecklistSignatureUpload, parseChecklistSignatureAnswer } from "./checklist.signature.js";
import type { ImpoundChecklistLinkService, YardExitWriteContext } from "../impound/impound.checklist-link.service.js";
import type { PrismaClient } from "@prisma/client";
import type { UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import { ImpoundService, getMemoryImpoundRepositoryForTests } from "../impound/impound.service.js";
import { ImpoundError } from "../impound/impound.types.js";
import { readResponsibleSignature } from "./yard-exit-proof.js";

type ActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  // B-O6R-07c-b1 — o escopo por objeto da vistoria decide pelos papéis do ator (`actorMutatesAssignedOnly`). O
  // ator HTTP (`requireTenantContext`) e o do lote os carregam; chamadores internos sem papel (o provisionamento
  // do despacho) não caem no escopo — a mesma regra de presença do 07a.
  readonly roles?: WorkOrderActorContext["roles"];
  readonly permissions?: WorkOrderActorContext["permissions"];
};

export type ChecklistTemplateDetail = ChecklistTemplate & { readonly activeRuns: number };

export type ChecklistRenderSchema = {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly type: string;
  readonly version: number;
  readonly schema: Record<string, unknown>;
  readonly components: readonly ChecklistTemplateComponent[];
};

function bindToCurrentRecipient(metadata: Record<string, unknown>, activeRelease: NonNullable<YardExitWriteContext["activeRelease"]>): Record<string, unknown> {
  if (metadata.recipientPartyId === undefined || metadata.recipientVersion === undefined) {
    throw new ChecklistError(409, "YARD_EXIT_RECIPIENT_CHANGED", "yard_exit_recipient_changed", "recipientPartyId and recipientVersion are missing; send the values of the current release recipient with the proof.");
  }
  if (metadata.recipientPartyId !== (activeRelease.recipientPartyId ?? null)
      || metadata.recipientVersion !== activeRelease.recipientVersion) {
    throw new ChecklistError(409, "YARD_EXIT_RECIPIENT_CHANGED", "yard_exit_recipient_changed", "The release recipient changed; collect the proof again.");
  }
  return { ...metadata, recipientPartyId: activeRelease.recipientPartyId ?? null, recipientVersion: activeRelease.recipientVersion };
}

export function assertYardExitAcknowledgement(
  context: YardExitWriteContext,
  input: CreateChecklistAcknowledgementInput,
): void {
  const recipientPartyId = typeof input.metadata.recipientPartyId === "string"
    ? input.metadata.recipientPartyId.trim()
    : "";
  if (!context.recipientPartyId || recipientPartyId !== context.recipientPartyId) {
    throw new ChecklistError(422, "YARD_EXIT_RECIPIENT_REQUIRED", "yard_exit_recipient_required", "Acknowledgement must identify the current release recipient.");
  }
  // B-LEG-M02-04b-serv (E2.4): a ciência tem de COERIR com a assinatura colhida — `refused` sem recusa
  // assinada (ou o contrário) é corpo inválido, não prova. Só há o que coerir quando a assinatura foi
  // colhida (saída ligada: o completeRun a exige antes do pending_ack); sem ela, valem as regras da 04a
  // (recusa com motivo + duas testemunhas) e o portão comum continua barrando a prova incompleta.
  if (context.recipientSignatureStatus !== undefined) {
    const claimsRefused = input.metadata.refused === true;
    const signatureRefused = context.recipientSignatureStatus === "refused";
    if (claimsRefused !== signatureRefused) {
      throw new ChecklistError(422, "YARD_EXIT_REFUSAL_INCONSISTENT", "yard_exit_refusal_inconsistent", "Refusal metadata must match the recipient signature collected in this inspection.");
    }
  }
  // E2.10: carimbo de versão vencido no corpo = o retirante trocou depois de quem age ver a tela → 409.
  const bodyVersion = typeof input.metadata.recipientVersion === "number" && Number.isInteger(input.metadata.recipientVersion)
    ? input.metadata.recipientVersion
    : undefined;
  if (context.activeRelease && bodyVersion !== undefined && bodyVersion !== context.activeRelease.recipientVersion) {
    throw new ChecklistError(409, "YARD_EXIT_RECIPIENT_CHANGED", "yard_exit_recipient_changed", "The release recipient changed; collect the acknowledgement again.");
  }
  if (context.comparison.state === "comparable" && context.comparison.differences.length > 0 && !input.observation?.trim()) {
    throw new ChecklistError(422, "DIVERGENCE_OBSERVATION_REQUIRED", "divergence_observation_required", "Divergence requires an observation.");
  }
  if (input.metadata.refused !== true) return;
  const reason = typeof input.metadata.refusalReason === "string" ? input.metadata.refusalReason.trim() : "";
  const witnesses = Array.isArray(input.metadata.witnesses)
    ? input.metadata.witnesses.filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    : [];
  if (!reason || new Set(witnesses).size !== 2) {
    throw new ChecklistError(422, "YARD_EXIT_REFUSAL_INCOMPLETE", "yard_exit_refusal_incomplete", "Refusal requires a reason and two distinct witnesses.");
  }
}

// B-O6R-07c-b1 (Ω6R-SEC-002, item 51 `P-SAN3-CHECKLIST-RUN-SEM-ESCOPO-POR-OBJETO`) — a recusa de escopo da
// vistoria: 403 `not_assigned_to_actor`, como a da OS; carrega a marca "já foi técnico da OS" (`D2-07c`) para o
// lote devolver conflito em vez de recusa.
export class ChecklistRunNotAssignedError extends ChecklistError {
  constructor(readonly wasPreviouslyAssigned: boolean) {
    super(
      403,
      "CHECKLIST_RUN_NOT_ASSIGNED",
      "not_assigned_to_actor",
      "Field actors can only change checklist runs linked to a work order assigned to them.",
    );
  }
}

export type ApplicabilityRuleRequest = Omit<DeclaredApplicabilityRule, "role"> & { readonly role?: ChecklistApplicabilityRole };

export class ChecklistService {
  constructor(
    private readonly repository: ChecklistRepository,
    private readonly resolveWorkOrderServiceFn?: () => Promise<WorkOrderService>,
    private readonly resolveYardServiceFn?: () => Promise<
      Pick<ImpoundChecklistLinkService, "getYardExitWriteContext">
    >,
    // Sem leitor injetado (construção direta) vale a organização inteira, como no serviço de vínculo de pátio.
    private readonly resolveReachFn: (actor: ActorContext) => Promise<EffectiveUserAccessScope> = async () =>
      resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]),
    private readonly accessScopes?: UserAccessScopeReader,
    private readonly custodyProcess?: Pick<ImpoundService, "assertYardChecklistReach">,
  ) {}

  listComponents() {
    return CHECKLIST_COMPONENT_CATALOG;
  }

  listTemplates(actor: ActorContext): Promise<readonly ChecklistTemplate[]> {
    return this.repository.listTemplates(actor.tenantId);
  }

  listAvailableTemplates(actor: ActorContext): Promise<readonly ChecklistTemplate[]> {
    return this.repository.listPublishedTemplates(actor.tenantId);
  }

  async createTemplate(
    actor: ActorContext,
    input: CreateChecklistTemplateInput,
  ): Promise<ChecklistTemplate> {
    const existing = await this.repository.listTemplates(actor.tenantId);
    if (existing.some((template) => template.name === input.name && !template.deletedAt && template.status !== "inactive" && template.status !== "archived")) {
      throw new ChecklistError(409, "CHECKLIST_TEMPLATE_NAME_EXISTS", "template_name_exists", "Já existe um modelo ativo com este nome.");
    }
    const template = await this.repository.createTemplate({
      ...input,
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
    });

    await this.audit(actor, CHECKLIST_AUDIT_ACTIONS.templateCreated, "checklist_template", template.id, {
      type: template.type,
      status: template.status,
    });

    return template;
  }

  async getTemplate(actor: ActorContext, checklistId: string): Promise<ChecklistTemplate> {
    const template = await this.repository.getTemplate(actor.tenantId, checklistId);

    if (!template) {
      throw new ChecklistError(404, "CHECKLIST_NOT_FOUND", "checklist_not_found", "Checklist not found.");
    }

    return template;
  }

  async getTemplateDetail(actor: ActorContext, checklistId: string): Promise<ChecklistTemplateDetail> {
    const detail = await this.repository.getTemplateDetail(actor.tenantId, checklistId);
    if (!detail) {
      throw new ChecklistError(404, "CHECKLIST_NOT_FOUND", "checklist_not_found", "Checklist not found.");
    }
    return { ...detail.template, activeRuns: detail.activeRuns };
  }

  // Ω3-c (port resolveChecklistSnapshot) — resolve o snapshot congelável de um template. Só congela
  // template PUBLICADO e não-deletado (paridade com o guard de createRun/render). tenant-scoped.
  // Retorna null (não erro) quando não há template, não está publicado, ou foi deletado — o despacho
  // segue sem checklist. Nunca lança: o congelamento é efeito colateral do despacho.
  async snapshotPublishedTemplate(tenantId: string, checklistId: string): Promise<Record<string, unknown> | null> {
    const template = await this.repository.getTemplate(tenantId, checklistId);
    if (!template || template.status !== "published" || template.deletedAt) {
      return null;
    }
    return buildChecklistSnapshot(template);
  }

  async updateTemplate(
    actor: ActorContext,
    checklistId: string,
    input: UpdateChecklistTemplateInput,
  ): Promise<ChecklistTemplateDetail> {
    assertTemplateStatusUsesDedicatedEndpoint(input.status);
    if (input.name !== undefined || input.status !== undefined) {
      const current = await this.repository.getTemplate(actor.tenantId, checklistId);
      const targetStatus = input.status ?? current?.status;
      const targetName = input.name ?? current?.name;
      if (current && !current.deletedAt && targetStatus !== "inactive" && targetStatus !== "archived") {
        const existing = await this.repository.listTemplates(actor.tenantId);
        if (existing.some((template) => template.id !== checklistId && template.name === targetName && !template.deletedAt && template.status !== "inactive" && template.status !== "archived")) {
          throw new ChecklistError(409, "CHECKLIST_TEMPLATE_NAME_EXISTS", "template_name_exists", "Já existe um modelo ativo com este nome.");
        }
      }
    }
    // CHECKLIST P1 PR-02c (junta): remover um campo JÁ RESPONDIDO esbarra na FK `Restrict` de
    // `checklist_run_answers.component_id` e o Prisma sobe P2003 cru — que chegava ao tenant admin
    // como texto de banco no toast. O Restrict está CERTO (a resposta do técnico não pode ficar
    // órfã); o que faltava era traduzir a recusa para linguagem de negócio.
    let result;
    try {
      result = await this.repository.updateTemplate({
        ...input,
        tenantId: actor.tenantId,
        checklistId,
        actorUserId: actor.userId,
      });
    } catch (error) {
      if (error instanceof ChecklistTemplateStaleError) {
        throw new ChecklistError(409, "CHECKLIST_TEMPLATE_STALE", "template_changed_since_read", "Este modelo mudou desde a última leitura. Recarregue e tente novamente.");
      }
      if (error instanceof ChecklistTemplateInUseError) {
        throw new ChecklistError(409, "CHECKLIST_TEMPLATE_IN_USE", "template_has_active_runs", `${error.activeRuns} vistoria(s) em andamento usam este modelo. Aguarde a conclusão para alterar campos.`);
      }
      if (isForeignKeyViolation(error)) {
        throw new ChecklistError(
          409,
          "CHECKLIST_COMPONENT_IN_USE",
          "component_has_answers",
          "Um dos campos removidos já foi respondido em uma vistoria. Ele não pode ser excluído — mantenha o campo no formulário (você pode deixá-lo opcional) ou conclua as vistoriais em andamento antes.",
        );
      }
      throw error;
    }

    if (!result) {
      throw new ChecklistError(404, "CHECKLIST_NOT_FOUND", "checklist_not_found", "Checklist not found.");
    }

    const { template, previous, activeRuns } = result;

    await this.audit(actor, CHECKLIST_AUDIT_ACTIONS.templateUpdated, "checklist_template", template.id, {
      status: template.status,
      version: template.version,
      versionFrom: previous.version,
      versionTo: template.version,
      // Junta PR-02c (ALTA do dba): trocar o `type` de um modelo PUBLICADO muda o significado de
      // uma versão já congelada — o snapshot do despacho e as vistorias em andamento apontam para
      // (modelo, versão). A troca continua permitida (é metadado, sem efeito de runtime), mas
      // deixa de ser invisível: fica na trilha de auditoria, com destaque quando é em publicado.
      ...(input.type && input.type !== previous.type
        ? {
            typeFrom: previous.type,
            typeTo: input.type,
            typeChangedWhilePublished: previous.status === "published",
          }
        : {}),
    });

    return { ...template, activeRuns };
  }

  async archiveTemplate(actor: ActorContext, checklistId: string, expectedUpdatedAt?: Date): Promise<void> {
    let result;
    try {
      result = await this.repository.archiveTemplate(actor.tenantId, checklistId, actor.userId, expectedUpdatedAt);
    } catch (error) {
      if (error instanceof ChecklistTemplateStaleError) {
        throw new ChecklistError(409, "CHECKLIST_TEMPLATE_STALE", "template_changed_since_read", "Este modelo mudou desde a última leitura. Recarregue e tente novamente.");
      }
      throw error;
    }

    if (!result) {
      throw new ChecklistError(404, "CHECKLIST_NOT_FOUND", "checklist_not_found", "Checklist not found.");
    }

    const { template } = result;

    await this.audit(actor, CHECKLIST_AUDIT_ACTIONS.templateDeleted, "checklist_template", template.id, {
      status: template.status,
    });
  }

  async publishTemplate(
    actor: ActorContext,
    checklistId: string,
    expectedUpdatedAt?: Date,
    applicability: readonly ApplicabilityRuleRequest[] = [],
  ): Promise<ChecklistTemplateDetail> {
    const declared = applicability.map(completeApplicabilityRule);
    await this.assertRulesWithinReach(actor, declared.map((rule) => rule.yardId));
    const current = await this.repository.getTemplate(actor.tenantId, checklistId);
    if (current && !current.deletedAt) {
      const existing = await this.repository.listTemplates(actor.tenantId);
      if (existing.some((template) => template.id !== checklistId && template.name === current.name && !template.deletedAt && template.status !== "inactive" && template.status !== "archived")) {
        throw new ChecklistError(409, "CHECKLIST_TEMPLATE_NAME_EXISTS", "template_name_exists", "Já existe um modelo ativo com este nome.");
      }
    }
    let result;
    try {
      result = await this.repository.publishTemplate(actor.tenantId, checklistId, actor.userId, expectedUpdatedAt, declared);
    } catch (error) {
      if (error instanceof ChecklistTemplateStaleError) {
        throw new ChecklistError(409, "CHECKLIST_TEMPLATE_STALE", "template_changed_since_read", "Este modelo mudou desde a última leitura. Recarregue e tente novamente.");
      }
      throw error;
    }

    if (!result) {
      throw new ChecklistError(404, "CHECKLIST_NOT_FOUND", "checklist_not_found", "Checklist not found.");
    }

    const { template, activeRuns } = result;

    if (template.components.length === 0) {
      throw new ChecklistError(422, "CHECKLIST_INVALID", "components_required", "Published checklist requires at least one component.");
    }

    await this.audit(actor, CHECKLIST_AUDIT_ACTIONS.templatePublished, "checklist_template", template.id, {
      version: template.version,
      type: template.type,
      declaredApplicability: declared.length,
    });

    return { ...template, activeRuns };
  }

  async listApplicabilityRules(
    actor: ActorContext,
    filter: { readonly yardId?: string; readonly vehicleInspectionType?: string } = {},
  ): Promise<readonly ChecklistApplicabilityRule[]> {
    const reach = await this.resolveReachFn(actor);
    const rules = await this.repository.listApplicabilityRules(actor.tenantId);
    // Regra de todos os pátios vale para o pátio de quem pergunta, então ele a enxerga; a de outro pátio, não.
    return rules
      .filter((rule) => rule.yardId === undefined || canAccessRequiredYard(reach, rule.yardId))
      .filter((rule) => filter.yardId === undefined || rule.yardId === undefined || rule.yardId === filter.yardId)
      .filter((rule) => filter.vehicleInspectionType === undefined || rule.vehicleInspectionType === filter.vehicleInspectionType);
  }

  async createApplicabilityRule(
    actor: ActorContext,
    input: ApplicabilityRuleRequest & { readonly templateId?: string },
  ): Promise<ChecklistApplicabilityRule> {
    if (!input.templateId) throw checklistApplicabilityIncompleteError();
    const rule = completeApplicabilityRule(input);
    await this.assertRulesWithinReach(actor, [rule.yardId]);
    return this.repository.createApplicabilityRule({
      ...rule,
      tenantId: actor.tenantId,
      templateId: input.templateId,
      createdBy: actor.userId,
    });
  }

  async updateApplicabilityRule(
    actor: ActorContext,
    ruleId: string,
    changes: Omit<UpdateChecklistApplicabilityRuleInput, "tenantId" | "ruleId" | "updatedBy">,
  ): Promise<ChecklistApplicabilityRule> {
    const reach = await this.resolveReachFn(actor);
    const current = (await this.repository.listApplicabilityRules(actor.tenantId)).find((rule) => rule.id === ruleId);
    // 404 uniforme: inexistente, de outra organização ou de pátio fora do alcance respondem igual.
    if (!current || (current.yardId !== undefined && !canAccessRequiredYard(reach, current.yardId))) {
      throw checklistApplicabilityRuleNotFoundError();
    }
    const yardId = changes.yardId === null ? undefined : changes.yardId ?? current.yardId;
    await this.assertRulesWithinReach(actor, [current.yardId, yardId]);
    completeApplicabilityRule({
      role: changes.role ?? current.role,
      vehicleInspectionType:
        changes.vehicleInspectionType === null
          ? undefined
          : changes.vehicleInspectionType ?? current.vehicleInspectionType,
    });
    const updated = await this.repository.updateApplicabilityRule({
      ...changes,
      tenantId: actor.tenantId,
      ruleId,
      updatedBy: actor.userId,
    });
    if (!updated) throw checklistApplicabilityRuleNotFoundError();
    return updated;
  }

  /** Declarar para um pátio exige o pátio; declarar para todos (sem pátio) exige a organização inteira. */
  private async assertRulesWithinReach(actor: ActorContext, yardIds: readonly (string | undefined)[]): Promise<void> {
    if (yardIds.length === 0) return;
    const reach = await this.resolveReachFn(actor);
    for (const yardId of yardIds) {
      if (reach.organizationWide) return;
      if (yardId === undefined) throw checklistApplicabilityOrganizationScopeError();
      if (!canAccessRequiredYard(reach, yardId)) throw checklistApplicabilityYardNotFoundError();
    }
  }

  // P-CHK-INATIVAR-COM-RUN-ATIVA (achado da junta do PR-02c) — inativar um modelo NÃO pode derrubar quem já
  // está no meio da vistoria. "Inativo" promete na própria tela "fora das NOVAS ordens": o formulário continua
  // sendo servido enquanto existir vistoria VIVA daquele modelo na organização, e o bloqueio real fica em
  // `createRun` (nenhuma vistoria NOVA nasce de modelo inativo). Rascunho e arquivado seguem recusados.
  async renderChecklist(actor: ActorContext, checklistId: string): Promise<ChecklistRenderSchema> {
    const template = await this.repository.getTemplateForRun(actor.tenantId, checklistId);

    if (!template) {
      throw new ChecklistError(404, "CHECKLIST_NOT_FOUND", "checklist_not_found", "Checklist not found.");
    }

    if (template.status !== "published") {
      const servesActiveRun =
        (template.status === "inactive" || template.status === "archived") &&
        (await this.repository.hasActiveRunsForTemplate(actor.tenantId, template.id));

      // E4-01 (E3-20): arquivado sem vistoria viva não existe para quem pede — 404, como nas outras portas.
      if (template.status === "archived" && !servesActiveRun) {
        throw new ChecklistError(404, "CHECKLIST_NOT_FOUND", "checklist_not_found", "Checklist not found.");
      }

      if (!servesActiveRun) {
        throw new ChecklistError(409, "CHECKLIST_NOT_PUBLISHED", "checklist_not_published", "Checklist must be published before execution.");
      }
    }

    return {
      id: template.id,
      name: template.name,
      description: template.description,
      type: template.type,
      version: template.version,
      schema: template.schema,
      components: template.components,
    };
  }

  // CHECKLIST P1 PR-04c (§9) — o `role` entra pela ASSINATURA do serviço, não pelo parser: `CreateChecklistRunInput`
  // (o que o REST sabe montar) segue sem fase, e o campo extra só é preenchível por quem chama o serviço de
  // dentro do processo — hoje, apenas o provisionamento do despacho. Nenhum corpo HTTP consegue declarar em que
  // fase a vistoria nasceu.
  async createRun(
    actor: ActorContext,
    input: CreateChecklistRunInput & {
      readonly role?: ChecklistRunRole;
      // B-LEG-M02-03a — repassado ao repositório, que o executa DENTRO da transação da inserção: é como a
      // vistoria de pátio grava o vínculo AUTO ao processo na mesma unidade atômica da run (§2.3 do plano).
      readonly afterRunInserted?: AfterRunInserted;
    },
  ): Promise<ChecklistRun> {
    return this.createRunInternal(actor, input, true);
  }

  // d15colsrv (F2) — ENTRADA INTERNA TIPADA para a criação vazia do despacho (D-CHK-DISPATCH-CREATE). Diferente
  // de `createRun` (porta REST/sync), não aplica o gate de coleta/entrega: a run nasce SEM justificativa porque
  // será preenchida pelo guincheiro no app. A distinção é por esta assinatura, NUNCA por channel/User-Agent/
  // started_by/corpo/contexto sem papel.
  async provisionDispatchRun(
    actor: ActorContext,
    input: {
      readonly checklistId: string;
      readonly clientRunKey: string;
      readonly relatedEntityType: "work_order";
      readonly relatedEntityId: string;
      readonly role: ChecklistRunRole;
    },
  ): Promise<ChecklistRun> {
    return this.createRunInternal(actor, { ...input, answers: [] }, false);
  }

  private async createRunInternal(
    actor: ActorContext,
    input: CreateChecklistRunInput & {
      readonly role?: ChecklistRunRole;
      readonly afterRunInserted?: AfterRunInserted;
    },
    collectionGate: boolean,
  ): Promise<ChecklistRun> {
    this.assertCustodyScopeConfigured();
    // B-O6R-07c-b1 (plano 07c-b.4: `createRun` também passa pelo escopo) — hoje o papel de campo não tem
    // `checklist_runs:create` (a entrada do lote é `OS·SEM-ALCANCE`); se vier a ter, a vistoria que ele abre numa OS
    // passa pela mesma porta da OS. Criar vistoria avulsa (sem OS) não é escrita em OS e fica fora da P-07c.
    // B-SEG-OS-PATIO — os demais só abrem vistoria em OS dos pátios deles; fora deles, o 404 da OS inexistente.
    assertRunTarget(input);
    if (
      actorMutatesAssignedOnly(toWorkOrderActor(actor)) &&
      input.relatedEntityType === "work_order" &&
      typeof input.relatedEntityId === "string"
    ) {
      const workOrderService = await this.resolveWorkOrderService();
      try {
        await workOrderService.getForMutation(toWorkOrderActor(actor), input.relatedEntityId);
      } catch (error) {
        if (error instanceof WorkOrderError && error.reason === "not_assigned_to_actor") {
          throw new ChecklistRunNotAssignedError(isPreviouslyAssignedRefusal(error));
        }
        throw error;
      }
    } else if (input.relatedEntityType === "work_order" && typeof input.relatedEntityId === "string" && isRequestActor(actor)) {
      // F21 — a OS existe e está no alcance, também para quem vê a organização inteira. O despacho (chamador interno,
      // sem papel nem permissão) já leu a OS.
      await (await this.resolveWorkOrderService()).getForMutation(toWorkOrderActor(actor), input.relatedEntityId); // OS-PATIO:vistoria-criar
    } else if (!input.afterRunInserted) {
      // A criação AUTO já confere o processo no serviço de vínculo antes de chamar este método.
      await this.assertCustodyRunScope(actor, input); // segrecorte:F12:create predicate
    }

    const template = await this.getTemplate(actor, input.checklistId);

    if (template.status !== "published") {
      throw new ChecklistError(409, "CHECKLIST_NOT_PUBLISHED", "checklist_not_published", "Checklist must be published before execution.");
    }

    // d15colsrv (F2) — criação pública de coleta/entrega: só a gestão com a chave + justificativa, e execução
    // VAZIA (a justificativa entra antes da primeira resposta). A criação usa o mesmo predicado da execução.
    // Para criação EXTERNA (sem role) de fase não-exceção,
    // reexige a chave antiga `checklist_runs:create` (a rota foi alargada para admitir a chave nova). A criação
    // de custódia (role custódia, via impound) é composição interna e não passa pelo gate.
    const authorizeCreation = (executionTemplateType: ChecklistTemplate["type"]): void => {
      const exception = isCollectionExceptionRun({ role: input.role, executionTemplateType });
      if (input.collectionStartActionId && (!collectionGate || !exception)) throw collectionJustificationNotApplicable();
      if (!collectionGate) return;
      if (exception) {
        if (input.answers.length > 0) throw collectionExecutionEmptyRunRequired();
        if (!this.canExecuteCollectionException(actor)) throw collectionExecutionPermissionRequired();
        if (!input.collectionJustification?.trim()) throw collectionJustificationRequired();
      } else if (input.role === undefined && !(actor.permissions ?? []).includes("checklist_runs:create")) {
        throw checklistRunActionPermissionRequired("checklist_runs:create");
      }
    };
    authorizeCreation(template.type);
    if (input.clientRunKey?.startsWith(COLLECTION_START_KEY_PREFIX)) {
      throw new ChecklistError(422, "CHECKLIST_RUN_KEY_INVALID", "checklist_run_key_invalid", "Chave de vistoria inválida.");
    }
    const clientRunKey = input.collectionStartActionId
      ? `${COLLECTION_START_KEY_PREFIX}${actor.userId}:${input.collectionStartActionId}`
      : input.clientRunKey;
    const { run, created } = await this.repository.createRun(
      {
        ...input,
        clientRunKey,
        authorizeCreation,
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
      },
      template,
    );

    // D-CHK-DISPATCH-CREATE (achado MÉDIA do crítico) — SÓ audita e publica o evento de domínio quando a run
    // foi REALMENTE inserida. Se o repositório devolveu idempotentemente a run pré-existente (`created:false`,
    // por colisão de `client_run_key`: 2 despachos concorrentes da mesma OS ou 2× POST com a mesma chave),
    // PULA os dois efeitos — senão a auditoria "run created" sairia duplicada.
    //
    // B-O6R-06 (Omega6R-DIN-005) — A METRICA FATURADA NAO DEPENDE MAIS DESTE `if`. Ela e gravada dentro da
    // transacao do `repository.createRun` (`cloud-usage.capture.ts`), com chave derivada da RUN, e o ramo
    // `checklist_run.created` saiu de `cloud-usage.events.ts`. Antes, o unico produtor da unidade era o evento
    // publicado aqui: uma falha entre o commit da run e a medicao perdia a unidade para sempre, porque o replay
    // cai em `created:false` e nunca republica. Hoje o `created:false` significa "a unidade ja commitou com a run
    // do vencedor", e nao "a unidade foi pulada".
    if (!created && !input.afterRunInserted) {
      await this.assertCustodyRunScope(actor, run); // segrecorte:F12:create-replay predicate
    }
    if (created) {
      await this.audit(actor, CHECKLIST_AUDIT_ACTIONS.runCreated, "checklist_run", run.id, {
        templateId: template.id,
        templateVersion: template.version,
      });

      await publishDomainEvent(
        "checklist_run.created",
        {
          runId: run.id,
          templateId: template.id,
          status: run.status,
        },
        {
          tenantId: actor.tenantId,
          actorId: actor.userId,
        },
      );
    }

    return run;
  }

  listRuns(actor: ActorContext): Promise<readonly ChecklistRun[]> {
    return this.repository.listRuns(actor.tenantId);
  }

  async getRun(actor: ActorContext, runId: string): Promise<RepositoryRunDetails> {
    this.assertCustodyScopeConfigured();
    const run = await this.repository.getRun(actor.tenantId, runId);

    if (!run) {
      throw checklistRunNotFoundError();
    }

    return run;
  }

  // P0a — resolve a run pela chave durável do mobile (local_run_id → client_run_key). Usado pelo sync para
  // (a) pré-checar idempotência de `checklist.run_create` e (b) resolver o `local_run_id` que as demais ações
  // do lote (answer/marker/divergence/ack/attachment) usam para referenciar a run recém-criada. tenant-scoped.
  async findRunByClientKey(actor: ActorContext, clientRunKey: string): Promise<ChecklistRun | null> {
    this.assertCustodyScopeConfigured();
    if (clientRunKey.startsWith(COLLECTION_START_KEY_PREFIX)) return null;
    return this.repository.getRunByClientKey(actor.tenantId, clientRunKey);
  }

  // CHECKLIST P1 PR-04c (§8) — ADOÇÃO da run em voo: carimba a fase numa vistoria que já existe, sem criar
  // nada e sem publicar `checklist_run.created`. Publicar aqui seria justamente o defeito que a adoção existe
  // para evitar: a métrica FATURADA `checklist_runs_count` deduplica por `event.id`, então cada emissão nova é
  // uma unidade cobrada nova — e nenhuma vistoria nasceu.
  stampRunRole(actor: ActorContext, runId: string, role: ChecklistRunRole): Promise<boolean> {
    return this.repository.stampRunRole(actor.tenantId, runId, role);
  }

  // d15colsrv (F2) — grava a justificativa da vistoria de coleta/entrega num EXECUÇÃO JÁ PROVISIONADA (a que
  // nasceu do despacho e será preenchida pela gestão via web). Somente a fase de exceção confirmada, versão
  // corrente gravável e ator com a chave. Repetição idêntica do mesmo autor devolve o registro existente
  // (`recorded:false`); texto/autor diferente... o primeiro registro vence (409 no repositório).
  async recordCollectionJustification(
    actor: ActorContext,
    runId: string,
    reason: string,
  ): Promise<{ readonly run: ChecklistRun; readonly recorded: boolean }> {
    this.assertCustodyScopeConfigured();
    const details = await this.assertRunMutationScope(actor, runId);
    assertChecklistRunFieldWritable(details.run);
    if (!isCollectionExceptionRun(details.run)) throw collectionJustificationNotApplicable();
    if (!this.canExecuteCollectionException(actor)) throw collectionExecutionPermissionRequired();
    const result = await this.repository.recordCollectionJustification({
      tenantId: actor.tenantId,
      runId,
      actorUserId: actor.userId,
      reason,
    });
    if (!result) throw checklistRunNotFoundError();
    return { run: result.run, recorded: result.recorded };
  }

  // D-CHK-DISPATCH-CREATE — o guincheiro baixa a(s) run(s) pré-criada(s) da OS despachada pelo server_run_id.
  // Tenant-scoped (RLS herdada): OS de outro tenant → lista vazia (isolamento, nunca vaza existência).
  // `workOrderId` ausente/vazio → 422 (query malformada), coerente com o gate `checklist_runs:read` da rota.
  //
  // CONTRATO (achado BAIXO do crítico) — a lista pode ter >1 run: a `client_run_key` é
  // `dispatch:<workOrderId>:<checklistId>`, então se a OS TROCA de checklist entre despachos, o re-despacho
  // cria uma 2ª run (chave diferente) e ambas ficam ligadas à OS. Desambiguação: (1) a lista vem ORDENADA por
  // `created_at` desc (mais recente primeiro — a run vigente por recência); (2) o app deve casar pelo checklist
  // VIGENTE da OS passando o filtro opcional `?checklistId=` (aqui aplicado por `templateId`). Re-despacho com o
  // MESMO checklist continua idempotente (1 run). `checklistId` vazio → sem filtro (devolve todas, desc).
  //
  // B-SAN3-14 (R-A1) — sem `roleAware`, a vistoria de ENTREGA (`role = "delivery"`) fica fora da lista: o app antigo
  // casa só por modelo e pega a primeira não terminal, e a entrega do mesmo modelo receberia as respostas da coleta.
  // Ela só existe a partir deste bloco (o despacho passa a provisioná-la), então a lista sem o parâmetro é, para
  // esse app, exatamente a de hoje.
  async listRunsForWorkOrder(
    actor: ActorContext,
    workOrderIdRaw: unknown,
    checklistIdRaw?: unknown,
    options?: { readonly roleAware?: boolean },
  ): Promise<readonly ChecklistRun[]> {
    const workOrderId = typeof workOrderIdRaw === "string" ? workOrderIdRaw.trim() : "";

    if (!workOrderId) {
      throw new ChecklistError(
        422,
        "CHECKLIST_RUN_QUERY_INVALID",
        "work_order_id_required",
        "workOrderId is required.",
      );
    }

    const runs = await this.repository.listRunsByRelatedEntity(actor.tenantId, "work_order", workOrderId);
    const checklistId = typeof checklistIdRaw === "string" ? checklistIdRaw.trim() : "";

    let visible = checklistId ? runs.filter((run) => run.templateId === checklistId) : runs;

    if (!options?.roleAware) {
      visible = visible.filter((run) => run.role !== "delivery");
    }

    return visible;
  }

  /**
   * As vistorias das OS de uma página, em UMA consulta (modelo, fase e situação). Porta interna da lista de OS: quem
   * chama já recortou as OS pelo alcance do ator.
   */
  async listRunPhasesForWorkOrders(
    actor: ActorContext,
    workOrderIds: readonly string[],
  ): Promise<readonly WorkOrderRunPhase[]> {
    if (workOrderIds.length === 0) return [];
    return this.repository.listRunPhasesForWorkOrders(actor.tenantId, workOrderIds);
  }

  /**
   * B-WO-LEITURA — a lista de vistorias por OS para quem vai LER. O 422 do pedido sem `workOrderId` nasce em
   * `listRunsForWorkOrder`, ANTES da porta, e vale igual para todo papel (A8). Para o papel de campo, a OS alheia,
   * inexistente ou malformada responde a MESMA lista vazia (200 `[]`): o app trata 404 como offline (E6 do plano).
   * As runs alheias são lidas e descartadas aqui, no servidor — nunca saem.
   */
  async listRunsForWorkOrderForRead(
    actor: ActorContext,
    workOrderIdRaw: unknown,
    checklistIdRaw?: unknown,
    options?: { readonly roleAware?: boolean },
  ): Promise<readonly ChecklistRun[]> {
    const runs = await this.listRunsForWorkOrder(actor, workOrderIdRaw, checklistIdRaw, options);
    if (!(await this.canReadWorkOrder(actor, typeof workOrderIdRaw === "string" ? workOrderIdRaw.trim() : ""))) return []; // B-WO-LEITURA:vistoria-lista
    return runs;
  }

  /** B-WO-LEITURA — a OS é legível pelo ator? Empresa inteira: sim. Campo e pátio: `getForRead` sem 404/400; 503 sobe (fail-closed). */
  private async canReadWorkOrder(actor: ActorContext, workOrderId: string): Promise<boolean> {
    const woActor = toWorkOrderActor(actor);
    if (!actorReadsAssignedOnly(woActor, "vistoria") && !(await (await this.resolveWorkOrderService()).yardReadScopeFor(woActor))) return true; // B-USERS-CONCESSAO:vistoria-pred
    if (!workOrderId) return false;
    try {
      await (await this.resolveWorkOrderService()).getForRead(woActor, workOrderId, "vistoria"); // B-USERS-CONCESSAO:vistoria-porta
      return true;
    } catch (error) {
      if (error instanceof WorkOrderError && (error.statusCode === 404 || error.statusCode === 400)) return false;
      throw error;
    }
  }

  /**
   * B-WO-LEITURA — irmã de `assertRunMutationScope`, para LEITURA. O escopo resolve ANTES do `getRun` (S-W3): com o
   * resolvedor de perfil fora, inexistente e alheia respondem o mesmo 503. Toda recusa (OS alheia, OS sumida, run sem
   * OS) é o 404 do `getRun` para o inexistente.
   */
  async assertRunReadScope(actor: ActorContext, runId: string): Promise<RepositoryRunDetails> {
    this.assertCustodyScopeConfigured();
    const woActor = toWorkOrderActor(actor);
    // 503 nasce aqui, antes do getRun.
    const readScope = await (await this.resolveWorkOrderService()).readScopeFor(woActor, "vistoria"); // B-USERS-CONCESSAO:vistoria-escopo
    const details = await this.getRunWithinReach(actor, runId); // OS-PATIO:vistoria-leitura
    const relatedEntityType = details.run.relatedEntityType;
    if (readScope && relatedEntityType !== "work_order" && relatedEntityType !== "impound_process") {
      throw checklistRunNotFoundError(); // B-WO-LEITURA:vistoria-porta
    }
    return details;
  }

  /**
   * B-SEG-OS-PATIO — a vistoria cuja OS a pessoa lê, pela regra de leitura do perfil dela, seja qual for a de escrita: a de OS
   * fora do alcance é o 404 da vistoria inexistente. O alcance resolve antes do `getRun`. A de custódia e a avulsa não têm OS
   * e não são desta regra.
   */
  async getRunWithinReach(actor: ActorContext, runId: string): Promise<RepositoryRunDetails> {
    this.assertCustodyScopeConfigured();
    await (await this.resolveWorkOrderService()).yardReadScopeFor(toWorkOrderActor(actor));
    const details = await this.getRun(actor, runId);
    await this.assertCustodyRunScope(actor, details.run); // segrecorte:F12:read predicate
    return this.assertWorkOrderRunReadScope(actor, details);
  }

  private async assertWorkOrderRunReadScope(actor: ActorContext, details: RepositoryRunDetails): Promise<RepositoryRunDetails> {
    if (details.run.relatedEntityType !== "work_order") return details;
    if (!(await this.canReadWorkOrder(actor, (details.run.relatedEntityId ?? "").trim()))) throw checklistRunNotFoundError(); // OS-PATIO:vistoria
    return details;
  }

  /** B-O6R-07c-b1 (D-07c-IDEMP) — o papel de campo confere a repetição ANTES do escopo; quem chama só devolve o que a mesma ação gravou. */
  async getRunForReplay(actor: ActorContext, runId: string): Promise<RepositoryRunDetails> {
    if (!actorMutatesAssignedOnly(toWorkOrderActor(actor))) return this.getRunWithinReach(actor, runId); // OS-PATIO:vistoria-repeticao
    const details = await this.getRun(actor, runId);
    await this.assertCustodyRunScope(actor, details.run); // segrecorte:F12:sync predicate
    return details;
  }

  /** D-07c-IDEMP na coleta — a mesma ação do mesmo ator, já gravada, responde o que gravou, ainda que a OS tenha mudado de responsável. */
  async findCollectionReplay(actor: ActorContext, runId: string, action: CollectionMobileAction): Promise<RepositoryRunDetails | null> {
    return this.repository.findCollectionReplay(actor.tenantId, runId, {
      userId: actor.userId, actionId: action.actionId, fingerprint: action.fingerprint,
    });
  }

  async assertNoCollectionReceipt(actor: ActorContext, actionId: string): Promise<void> {
    if (await this.repository.hasCollectionReceipt(actor.tenantId, actor.userId, actionId)) {
      throw collectionActionConflictError();
    }
  }

  // Usado também pelo recibo de sync, cujo estado gravado pode preceder uma mudança de alcance.
  async assertCustodyRunScope(actor: ActorContext, run: { readonly relatedEntityType?: string | null; readonly relatedEntityId?: string | null }): Promise<void> {
    if (run.relatedEntityType !== "impound_process") return;
    this.assertCustodyScopeConfigured();
    if (!this.custodyProcess) throw this.scopeReaderUnavailable();
    const processId = run.relatedEntityId?.trim();
    if (!processId) throw checklistRunNotFoundError();
    try {
      await this.custodyProcess.assertYardChecklistReach(toWorkOrderActor(actor), processId);
    } catch (error) {
      if (error instanceof ImpoundError && (error.statusCode === 404 || error.reason === "invalid_uuid")) {
        throw checklistRunNotFoundError();
      }
      throw error;
    }
  }

  async assertCustodyAttachmentReceiptScope(actor: ActorContext, runId: string): Promise<void> {
    this.assertCustodyScopeConfigured();
    const details = await this.repository.getRun(actor.tenantId, runId);
    if (details) await this.assertCustodyRunScope(actor, details.run); // segrecorte:F12:sync-attachment-receipt predicate
  }

  private assertCustodyScopeConfigured(): void {
    if (this.custodyProcess && !this.accessScopes) throw this.scopeReaderUnavailable();
  }

  private scopeReaderUnavailable(): ChecklistError {
    return new ChecklistError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
  }

  /**
   * B-O6R-07c-b1 (Ω6R-SEC-002; item 51 `P-SAN3-CHECKLIST-RUN-SEM-ESCOPO-POR-OBJETO`) — O PONTO ÚNICO de escopo por
   * objeto da vistoria. Quem escreve numa execução (responder, anotar, anexar, marcar avaria, concluir, registrar
   * divergência, dar ciência — e reabrir) passa por aqui ANTES de qualquer outra regra.
   *
   * run (404 do cross-tenant, inalterado) → OS da run → a porta da OS (`WorkOrderService.getForMutation`, o mesmo
   * casamento duplo do 07a, sem ramo de despacho: `D1-07c` = (c), despachar já atribui).
   * - Papel `tenant_wide`: passa se lê a OS da vistoria (`getRunWithinReach`); chamador interno sem papel: passa.
   * - Run SEM OS, para o papel de campo: NEGA (fail-closed, S-ORFA). A vistoria avulsa não tem dono provável.
   * - OS da run que não se acha (apagada, outra organização): NEGA com o mesmo 403 — a run existe e é desta
   *   organização; dizer 404 mentiria sobre ela.
   * - Recusa de escopo da OS: vira `ChecklistRunNotAssignedError`, levando a marca de ex-técnico (`D2-07c`).
   */
  async assertRunMutationScope(actor: ActorContext, runId: string): Promise<RepositoryRunDetails> {
    this.assertCustodyScopeConfigured();
    const woActor = toWorkOrderActor(actor);
    const assignedOnly = actorMutatesAssignedOnly(woActor);
    if (!assignedOnly) await (await this.resolveWorkOrderService()).yardReadScopeFor(woActor);
    const details = await this.getRun(actor, runId);
    await this.assertCustodyRunScope(actor, details.run); // segrecorte:F12:mutate predicate

    if (!assignedOnly) {
      return this.assertWorkOrderRunReadScope(actor, details);
    }

    // B-LEG-M02-01 — o técnico com a permissão dedicada de vistoria do pátio atua sobre a custódia,
    // não sobre uma OS atribuída. O vínculo e a fase vêm do servidor; uma run avulsa não atravessa esta porta.
    if (
      details.run.relatedEntityType === "impound_process" &&
      (details.run.role === "custody_yard" || details.run.role === "custody_exit") &&
      actor.permissions?.includes("impound:yard_checklist_create")
    ) {
      return details;
    }

    const workOrderId =
      details.run.relatedEntityType === "work_order" && typeof details.run.relatedEntityId === "string"
        ? details.run.relatedEntityId.trim()
        : "";

    if (!workOrderId) {
      throw new ChecklistRunNotAssignedError(false);
    }

    const workOrderService = await this.resolveWorkOrderService();

    try {
      await workOrderService.getForMutation(woActor, workOrderId);
    } catch (error) {
      if (error instanceof WorkOrderError && error.reason === "not_assigned_to_actor") {
        throw new ChecklistRunNotAssignedError(isPreviouslyAssignedRefusal(error));
      }
      if (error instanceof WorkOrderError && (error.statusCode === 404 || error.statusCode === 400)) {
        throw new ChecklistRunNotAssignedError(false);
      }
      throw error;
    }

    return details;
  }

  // Rotas e sync sempre fornecem os papéis efetivos. A chave só habilita a exceção quando o perfil é elegível.
  canExecuteCollectionException(actor: ActorContext): boolean {
    return allowsCollectionWeb(actor.roles, actor.permissions);
  }

  // d15colsrv (F2, Q3/nota b) — o técnico DE FATO atribuído à OS termina pelo ramo de campo, comprovado pelo
  // resolvedor da OS (nunca pelo alcance amplo nem pelo rótulo). Papel de campo puro já passou por
  // `assertRunMutationScope` (atribuição provada); papel MISTO (campo + gestão) prova a atribuição real pelo
  // `getForAssignedRead` da mesma OS, que resolve pelo perfil de operador do ator.
  private async isAssignedFieldOperator(actor: ActorContext, run: ChecklistRun): Promise<boolean> {
    const woActor = toWorkOrderActor(actor);
    const scopes: Record<string, "tenant_wide" | "assigned_only" | "no_mutation" | undefined> = WORK_ORDER_MUTATION_SCOPE;
    const hasFieldRole = (woActor.roles ?? []).some((role) => scopes[role] === "assigned_only");
    if (!hasFieldRole) return false;
    if (actorMutatesAssignedOnly(woActor)) return true;
    if (run.relatedEntityType !== "work_order" || !run.relatedEntityId) return false;
    try {
      await (await this.resolveWorkOrderService()).getForAssignedRead(woActor, run.relatedEntityId.trim());
      return true;
    } catch (error) {
      if (error instanceof WorkOrderError && (error.statusCode === 404 || error.statusCode === 400)) return false;
      throw error;
    }
  }

  // d15colsrv (F2) — PREDICADO ÚNICO de autorização de escrita (rotas, sync e multipart abrem a entrada
  // composta; aqui o serviço aplica a chave certa por fase):
  //   · fase NÃO-exceção (custódia/genérica): reexige a chave antiga da ação (a chave nova não abre);
  //   · fase de exceção (coleta/entrega), escrito pelo campo atribuído (app): a chave antiga da ação basta;
  //   · fase de exceção, escrita pela GESTÃO via web: exige a chave nova E a justificativa registrada (a
  //     sucessora de reabertura referencia a anterior e não pede uma segunda — Q4).
  private async assertRunWriteAuthorized(
    actor: ActorContext,
    run: ChecklistRun,
    actionPermission: "checklist_runs:update" | "checklist_runs:complete" | "checklist_runs:acknowledge" | "checklist_runs:create",
  ): Promise<void> {
    if (!isCollectionExceptionRun(run)) {
      if (
        actionPermission !== "checklist_runs:create" &&
        run.role === "custody_exit" &&
        run.relatedEntityType === "impound_process" &&
        actor.permissions?.includes("impound:yard_exit_checklist_execute")
      ) return;
      if (!(actor.permissions ?? []).includes(actionPermission)) throw checklistRunActionPermissionRequired(actionPermission);
      return;
    }

    if (await this.isAssignedFieldOperator(actor, run)) {
      if (!(actor.permissions ?? []).includes(actionPermission)) throw checklistRunActionPermissionRequired(actionPermission);
      return;
    }

    if (!this.canExecuteCollectionException(actor)) throw collectionExecutionPermissionRequired();
    if (!run.collectionJustification && !run.reopenedFromRunId) throw collectionJustificationRequired();
  }

  async updateRun(
    actor: ActorContext,
    runId: string,
    input: UpdateChecklistRunInput,
    mobileAction?: CollectionMobileAction,
  ): Promise<RepositoryRunDetails> {
    // CHECKLIST P1 PR-03 (D-CHK-P1-RUN-LIFECYCLE) — a vistoria concluída é a prova do estado do veículo:
    // nenhuma escrita passa. Corrigir = reabrir (nova versão). O repositório repete a trava (defesa em
    // profundidade); aqui ela vale para QUALQUER repositório, inclusive os de teste.
    const existing = await this.assertRunMutationScope(actor, runId);
    await this.assertRunWriteAuthorized(actor, existing.run, "checklist_runs:update");
    const collection = isCollectionInspection(existing.run);
    if (!mobileAction || !collection) assertChecklistRunFieldWritable(existing.run);
    assertChecklistRunStatusTransition(input.status);
    const template = await this.repository.getTemplateForRun(actor.tenantId, existing.run.templateId);
    // B-LEG-M02-04b-serv (E2.10): a assinatura `responsible` da saída vigente é CARIMBADA PELO SERVIDOR com o
    // retirante da liberação ATIVA (id do terceiro + versão). O corpo do cliente não manda no vínculo: trocar o
    // retirante depois invalida a assinatura pela versão gravada aqui, não pelo que o app disse.
    const stampsRecipient = existing.run.role === "custody_exit"
      && input.answers.some((answer) => parseChecklistSignatureAnswer(answer.value)?.role === "responsible");
    const activeRelease = stampsRecipient
      ? (await this.assertCurrentYardExit(actor, existing))?.activeRelease
      : undefined;
    const collectionReadingIds = new Set<string>();
    const supplementalAnswers: UpdateChecklistRunInput["answers"][number][] = [];
    const answers = input.answers.flatMap((answer) => {
      const component = template?.components.find((item) => item.id === answer.componentId);
      if (!component && template && mobileAction && !mobileAction.preserveAnswerValue && collection &&
          isSupplementalInstrument(answer.componentId) &&
          !template.components.some((item) => collectionInstrument(item) === answer.componentId)) {
        supplementalAnswers.push(answer);
        collectionReadingIds.add(answer.componentId);
        return [];
      }
      if (!component) {
        throw new ChecklistError(404, "CHECKLIST_COMPONENT_NOT_FOUND", "checklist_component_not_found", "Checklist component not found.");
      }
      if (collection && collectionInstrument(component)) collectionReadingIds.add(answer.componentId);
      assertChecklistSignatureAnswer(component, answer.value);
      if (activeRelease && parseChecklistSignatureAnswer(answer.value)?.role === "responsible") {
        return [{
          ...answer,
          metadata: bindToCurrentRecipient(answer.metadata, activeRelease),
        }];
      }
      return [answer];
    });

    const run = await this.repository.updateRun({
      tenantId: actor.tenantId,
      runId,
      status: input.status,
      answers,
      answerChannel: input.answerChannel,
      supplementalAnswers,
      collectionReadingIds,
      collectionReceipt: mobileAction && { ...mobileAction, userId: actor.userId, checkOnly: !collection },
    });

    if (!run) {
      throw new ChecklistError(404, "CHECKLIST_RUN_NOT_FOUND", "checklist_run_not_found", "Checklist run not found.");
    }

    if (run.replayed) return run;
    await this.audit(actor, CHECKLIST_AUDIT_ACTIONS.runUpdated, "checklist_run", run.run.id, {
      status: run.run.status,
      answerCount: run.answers.length,
    });

    return run;
  }

  async createAttachment(actor: ActorContext, runId: string, input: CreateChecklistAttachmentInput): Promise<ChecklistAttachment> {
    await this.assertRunComponent(actor, runId, input.componentId);

    const attachment = await this.repository.createAttachment(actor.tenantId, runId, actor.userId, input);

    if (!attachment) {
      throw new ChecklistError(404, "CHECKLIST_RUN_NOT_FOUND", "checklist_run_not_found", "Checklist run not found.");
    }

    await this.audit(actor, CHECKLIST_AUDIT_ACTIONS.runUpdated, "checklist_run", runId, {
      attachmentId: attachment.id,
      componentId: attachment.componentId,
    });

    return attachment;
  }

  async createUploadedAttachment(
    actor: ActorContext,
    runId: string,
    upload: ChecklistAttachmentUpload,
    purpose?: "acknowledgement_signature",
  ): Promise<ChecklistAttachment> {
    let publicMetadata: JsonRecord;
    if (purpose === "acknowledgement_signature") {
      const details = await this.assertRunMutationScope(actor, runId);
      await this.assertRunWriteAuthorized(actor, details.run, "checklist_runs:acknowledge");
      const template = await this.repository.getTemplateForRun(actor.tenantId, details.run.templateId);
      if (!template?.components.some((component) => component.id === upload.componentId)) {
        throw new ChecklistError(404, "CHECKLIST_COMPONENT_NOT_FOUND", "checklist_component_not_found", "Checklist component not found.");
      }
      const clientActionId = typeof upload.metadata.clientActionId === "string" ? upload.metadata.clientActionId.trim() : "";
      const signerName = typeof upload.metadata.signerName === "string" ? upload.metadata.signerName.trim() : "";
      const signerRole = typeof upload.metadata.signerRole === "string" ? upload.metadata.signerRole.trim() : "";
      if (!clientActionId || clientActionId.length > 128 || !signerName || signerName.length > 200 || !signerRole || signerRole.length > 100 || upload.file.mimeType !== "image/png") {
        throw new ChecklistError(400, "CHECKLIST_SIGNATURE_INVALID", "signature_metadata_invalid", "Informe nome, papel e assinatura em PNG.");
      }
      publicMetadata = { purpose, clientActionId, signerName, signerRole };
      const existing = details.attachments.find((attachment) =>
        attachment.createdBy === actor.userId && attachment.metadata.purpose === purpose && attachment.metadata.clientActionId === clientActionId);
      if (existing) {
        if (existing.metadata.checksumSha256 !== createHash("sha256").update(upload.file.buffer).digest("hex") || existing.metadata.signerName !== signerName || existing.metadata.signerRole !== signerRole) {
          throw new ChecklistError(409, "CHECKLIST_SIGNATURE_CONFLICT", "signature_payload_mismatch", "Esta assinatura já foi registrada com outro conteúdo.");
        }
        return existing;
      }
      if (details.run.status !== "pending_acknowledgement") {
        throw new ChecklistError(409, "ACKNOWLEDGEMENT_NOT_REQUIRED", "acknowledgement_not_required", "Checklist run is not pending acknowledgement.");
      }
    } else {
      const component = await this.assertRunComponent(actor, runId, upload.componentId);
      publicMetadata = assertChecklistSignatureUpload(component, upload.file.mimeType, upload.metadata);
    }

    // B-O6R-07b (Ω6R-SEC-004) — O SCAN NASCE AQUI. Esta via NÃO tinha scanner nenhum: nem Noop.
    // `createUploadedAttachment` ia direto de `assertRunComponent` para `saveChecklistAttachmentFile`,
    // e a única checagem de tipo era a allowlist contra o MIME DECLARADO no parser. Agora o gate único
    // roda depois do `assertRunComponent` (posse antes de verificação, como nas irmãs) e antes do save.
    const verification = await verifyUploadContent({
      via: "V4",
      buffer: upload.file.buffer,
      declaredMimeType: upload.file.mimeType,
      allowedMimeTypes: getChecklistAttachmentStorageConfig().allowedMimeTypes,
      scan: {
        tenantId: actor.tenantId,
        evidenceId: runId,
        clientEvidenceId: upload.componentId,
      },
    }).catch((error: unknown) => {
      throw toChecklistAttachmentGateError(error);
    });

    const stored = await saveChecklistAttachmentFile({
      tenantId: actor.tenantId,
      runId,
      upload: upload.file,
      verification,
    });

    try {
      const attachment = await this.repository.createAttachment(actor.tenantId, runId, actor.userId, {
        componentId: upload.componentId,
        fileUrl: stored.fileUrl,
        fileName: stored.fileName,
        mimeType: stored.mimeType,
        sizeBytes: stored.sizeBytes,
        metadata: {
          ...publicMetadata,
          storageProvider: stored.storageDriver,
          storageDriver: stored.storageDriver,
          storageKey: stored.storageKey,
          checksumSha256: stored.checksum,
        },
      }, purpose);

      if (!attachment) {
        throw new ChecklistError(404, "CHECKLIST_RUN_NOT_FOUND", "checklist_run_not_found", "Checklist run not found.");
      }

      await this.audit(actor, CHECKLIST_AUDIT_ACTIONS.attachmentUploaded, "checklist_run", runId, {
        runId,
        componentId: attachment.componentId,
        attachmentId: attachment.id,
        fileName: attachment.fileName,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
      });

      await publishDomainEvent(
        "checklist_run.attachment_uploaded",
        {
          runId,
          componentId: attachment.componentId,
          attachmentId: attachment.id,
          fileName: attachment.fileName,
          mimeType: attachment.mimeType,
          sizeBytes: attachment.sizeBytes,
        },
        {
          tenantId: actor.tenantId,
          actorId: actor.userId,
        },
      );

      return attachment;
    } catch (error) {
      await deleteStoredChecklistAttachmentFile(stored.storageKey, stored.storageDriver);
      if (purpose === "acknowledgement_signature") {
        const refreshed = await this.repository.getRun(actor.tenantId, runId);
        const duplicate = refreshed?.attachments.find((attachment) => attachment.createdBy === actor.userId &&
          attachment.metadata.purpose === purpose && attachment.metadata.clientActionId === publicMetadata.clientActionId &&
          attachment.metadata.checksumSha256 === stored.checksum && attachment.metadata.signerName === publicMetadata.signerName &&
          attachment.metadata.signerRole === publicMetadata.signerRole);
        if (duplicate) return duplicate;
      }
      throw error;
    }
  }

  async getAttachmentDownload(
    actor: ActorContext,
    runId: string,
    attachmentId: string,
  ): Promise<ChecklistAttachmentDownload> {
    const details = await this.assertRunReadScope(actor, runId); // B-WO-LEITURA:vistoria-anexo-download
    const attachment = details.attachments.find((item) => item.id === attachmentId);

    if (!attachment) {
      throw new ChecklistError(404, "CHECKLIST_ATTACHMENT_NOT_FOUND", "checklist_attachment_not_found", "Checklist attachment not found.");
    }

    const download = await resolveChecklistAttachmentDownload(attachment);

    await this.repository.recordAttachmentDownload(actor.tenantId, attachment, randomUUID());

    await publishDomainEvent(
      "checklist_run.attachment_downloaded",
      {
        runId,
        componentId: attachment.componentId,
        attachmentId: attachment.id,
        fileName: attachment.fileName,
        mimeType: attachment.mimeType,
        sizeBytes: download.sizeBytes ?? attachment.sizeBytes,
      },
      {
        tenantId: actor.tenantId,
        actorId: actor.userId,
      },
    );

    return download;
  }

  async createMarker(actor: ActorContext, runId: string, input: CreateChecklistMarkerInput): Promise<ChecklistMarker> {
    await this.assertRunComponent(actor, runId, input.componentId);

    const marker = await this.repository.createMarker(actor.tenantId, runId, actor.userId, input);

    if (!marker) {
      throw new ChecklistError(404, "CHECKLIST_RUN_NOT_FOUND", "checklist_run_not_found", "Checklist run not found.");
    }

    await this.audit(actor, CHECKLIST_AUDIT_ACTIONS.runUpdated, "checklist_run", runId, {
      markerId: marker.id,
      componentId: marker.componentId,
    });

    return marker;
  }

  async completeRun(
    actor: ActorContext,
    runId: string,
    input: CompleteChecklistRunInput,
  ): Promise<RepositoryRunDetails> {
    const existing = await this.assertRunMutationScope(actor, runId);
    await this.assertRunWriteAuthorized(actor, existing.run, "checklist_runs:complete");
    const yardExit = await this.assertCurrentYardExit(actor, existing);
    const hasDivergence = yardExit
      ? yardExit.comparison.state === "comparable" && yardExit.comparison.differences.length > 0
      : input.hasDivergence;

    if (hasDivergence && !input.observation?.trim()) {
      throw new ChecklistError(422, "DIVERGENCE_OBSERVATION_REQUIRED", "divergence_observation_required", "Divergence requires an observation.");
    }

    // Concluir de novo o que já está concluído (ou cancelado) é mutação de prova assinada → 409.
    assertChecklistRunFieldWritable(existing.run);

    // B-LEG-M02-04b-serv (E2.3/E2.4, A-11/A-12): a saída LIGADA a uma liberação ativa exige a assinatura de
    // quem retira (ou a recusa documentada) nesta mesma vistoria e SEMPRE passa pela ciência — mesmo sem
    // divergência. Sem liberação ativa, o comportamento da 04a permanece (E2.5).
    const requiresRecipientAcknowledgement = yardExit?.activeRelease !== undefined;
    if (requiresRecipientAcknowledgement) {
      await this.assertYardExitRecipientSignature(actor, existing);
    }

    const status = hasDivergence || requiresRecipientAcknowledgement ? "pending_acknowledgement" : "completed";
    // B-O6R-06 / EMENDA E1.2 — ESTE e o unico dos tres chamadores de `repository.completeRun` que
    // FATURA hoje (e o unico que publica `checklist_run.completed`). A unidade e gravada DENTRO da
    // transacao do UPDATE de status, com chave derivada da run — nao mais pelo consumidor do evento.
    const run = await this.repository.completeRun(actor.tenantId, runId, actor.userId, status, {
      meterCompletion: true,
    });

    if (!run) {
      throw new ChecklistError(404, "CHECKLIST_RUN_NOT_FOUND", "checklist_run_not_found", "Checklist run not found.");
    }

    await this.audit(actor, CHECKLIST_AUDIT_ACTIONS.runCompleted, "checklist_run", run.run.id, {
      status: run.run.status,
      hasDivergence,
    });

    // Junta PR-03 (ALTA do critico-adversarial) — a premissa original estava ERRADA. Quem alimenta
    // a base de rateio FATURADA não é só `checklist_run.created`: `checklist_run.completed` é
    // metric-key de cobrança e entra em `basisMetricKeys` do rateio
    // (cloud-cost-allocation.rules). Sem marcar a origem, CONCLUIR a vistoria reaberta contaria
    // como trabalho novo e DOBRARIA a base — cobrando o cliente pela correção de um erro nosso.
    // A conclusão da reabertura vai marcada; quem soma decide sem adivinhar.
    //
    // B-O6R-06 — a REGRA E A MESMA, o MECANISMO mudou de lugar: quem grava `quantity 0` para a conclusao
    // reaberta e o `buildChecklistRunUsageEvents` (`cloud-usage.capture.ts`), a partir de
    // `run.reopenedFromRunId` LIDO DA PROPRIA LINHA — nao mais de um booleano viajando dentro do payload
    // do evento. O `isReopenedRun` abaixo continua no evento para notificacao/realtime e auditoria.
    const isReopenedRun = Boolean(run.run.reopenedFromRunId);

    await publishDomainEvent(
      "checklist_run.completed",
      {
        runId: run.run.id,
        templateId: run.run.templateId,
        status: run.run.status,
        hasDivergence,
        isReopenedRun,
        ...(isReopenedRun ? { reopenedFromRunId: run.run.reopenedFromRunId } : {}),
      },
      {
        tenantId: actor.tenantId,
        actorId: actor.userId,
      },
    );

    return run;
  }

  /**
   * CHECKLIST P1 PR-03 (D-CHK-P1-RUN-LIFECYCLE) — REABRIR uma vistoria concluída.
   *
   * A vistoria concluída NUNCA é editada: nasce uma NOVA versão vinculada à anterior, herdando modelo/versão,
   * o vínculo com a OS/custódia, as respostas e as marcações de avaria. A original continua íntegra e legível
   * (é a prova do estado do veículo naquele momento) e a trilha de auditoria registra QUEM reabriu, QUANDO e
   * a partir de QUAL vistoria — com o motivo declarado.
   *
   * Gate de permissão: `checklist_runs:reopen` (gestão + admins). Ver checklist.permissions.ts.
   *
   * FATURAMENTO: publica `checklist_run.reopened`, NUNCA `checklist_run.created` — este último alimenta a
   * métrica FATURADA `checklist_runs_count` (cloud-usage.events), e cobrar de novo pela correção de uma
   * vistoria seria cobrar duas vezes o mesmo trabalho de campo.
   *
   * B-LEG-M02-10a — IDEMPOTÊNCIA DURÁVEL do ato de reabrir (A-04). Quando o cliente manda `client_action_id`,
   * o repositório grava um recibo na MESMA transação da versão nova (tabela `checklist_reopen_actions`):
   * repetir a chave com o mesmo pedido devolve a versão já gravada (`replayed`), e a mesma chave com pedido
   * diferente é recusada em 409 sem gravar nada. O replay NÃO re-audita nem re-publica o evento — o ato foi
   * registrado uma única vez — mas a resposta HTTP é idêntica (201 com o mesmo corpo), que é o que o cliente
   * precisa para sair do retry depois de um timeout ou de um restart do servidor. O gate continua
   * `checklist_runs:reopen` e o RBAC não muda (P-2 respondida: gestão reabre, guincheiro nunca).
   */
  async reopenRun(
    actor: ActorContext,
    runId: string,
    input: ReopenChecklistRunInput,
  ): Promise<{
    readonly run: RepositoryRunDetails;
    readonly previousRunId: string;
  }> {
    await this.assertRunMutationScope(actor, runId);

    // B-LEG-M02-15c (T-15c-R3, passo 8 do plano) — a vistoria HISTÓRICA importada do sistema antigo é prova
    // imutável: a reabertura criaria uma versão nova de um registro que o cliente não tem como refazer (o
    // sistema de origem não existe mais). A guarda fica no SERVIÇO — depois do controle de alcance e ANTES
    // do primeiro efeito — para valer em todo caminho de reabertura (rota mobile, console e interno). O mapa
    // do importador (`legacy_inspection_maps`) é quem diz se a run é histórica; run comum segue reabrível.
    if (await this.repository.isLegacyHistoricalRun?.(actor.tenantId, runId)) throw legacyHistoricalRunReadOnly();

    const result = await this.repository.reopenRun({
      tenantId: actor.tenantId,
      runId,
      actorUserId: actor.userId,
      reason: input.reason,
      ...(input.clientActionId ? { clientActionId: input.clientActionId } : {}),
    });

    if (!result) {
      throw new ChecklistError(404, "CHECKLIST_RUN_NOT_FOUND", "checklist_run_not_found", "Checklist run not found.");
    }

    if (result.replayed) {
      return {
        run: await this.getRun(actor, result.run.id),
        previousRunId: result.previous.id,
      };
    }

    await this.audit(actor, CHECKLIST_AUDIT_ACTIONS.runReopened, "checklist_run", result.run.id, {
      previousRunId: result.previous.id,
      previousStatus: result.previous.status,
      templateId: result.run.templateId,
      templateVersion: result.run.templateVersion,
      reason: input.reason,
      copiedAnswers: result.copiedAnswers,
      copiedMarkers: result.copiedMarkers,
    });

    await publishDomainEvent(
      "checklist_run.reopened",
      {
        runId: result.run.id,
        previousRunId: result.previous.id,
        templateId: result.run.templateId,
        status: result.run.status,
      },
      {
        tenantId: actor.tenantId,
        actorId: actor.userId,
      },
    );

    return {
      run: await this.getRun(actor, result.run.id),
      previousRunId: result.previous.id,
    };
  }

  async getComparison(actor: ActorContext, runId: string) {
    const details = await this.assertRunReadScope(actor, runId); // B-WO-LEITURA:vistoria-comparacao
    const authorId = details.run.collectionJustifiedBy;
    const [template, collectionJustifiedByName] = await Promise.all([
      this.repository.getTemplateForRun(actor.tenantId, details.run.templateId,
        details.run.role === "custody_yard" || details.run.role === "custody_exit" ? details.run : undefined),
      authorId ? this.repository.findCollectionAuthorName?.(actor.tenantId, authorId) : undefined,
    ]);

    return {
      run: { ...details.run, collectionJustifiedByName },
      template,
      answers: details.answers,
      markers: details.markers,
      attachments: details.attachments,
      comparison: {
        status: details.run.status,
        divergence: details.run.status === "pending_acknowledgement" || details.run.status === "completed_with_divergence",
      },
    };
  }

  async registerDivergence(
    actor: ActorContext,
    runId: string,
    input: RegisterDivergenceInput,
  ): Promise<RepositoryRunDetails> {
    // P0a — anexo de divergência só é criado quando há fileUrl (caminho REST). O sync do mobile registra a
    // divergência SEM arquivo (componente + observação): pula a criação de anexo para NUNCA gerar "anexo
    // fantasma" (schema exige file_url NOT NULL) e apenas marca a run como pending_acknowledgement.
    const existing = await this.assertRunMutationScope(actor, runId);
    await this.assertRunWriteAuthorized(actor, existing.run, "checklist_runs:update");
    await this.assertCurrentYardExit(actor, existing);
    assertChecklistRunFieldWritable(existing.run);

    let attachment: ChecklistAttachment | null = null;

    if (input.fileUrl) {
      attachment = await this.repository.createAttachment(actor.tenantId, runId, actor.userId, {
        componentId: input.componentId,
        fileUrl: input.fileUrl,
        fileName: input.fileName,
        mimeType: input.mimeType,
        metadata: {
          ...input.metadata,
          divergence: true,
        },
      });

      if (!attachment) {
        throw new ChecklistError(404, "CHECKLIST_RUN_NOT_FOUND", "checklist_run_not_found", "Checklist run not found.");
      }
    }

    // B-O6R-06 / EMENDA E1.2 — a trilha de DIVERGENCIA (REST e sync do mobile) NUNCA faturou
    // `checklist_run.completed`: ela publica `checklist_run.divergence_reported`. Continua valendo 0
    // unidades. Cobrar esta trilha e decisao de PRODUTO, nomeada em
    // `P-O6R-B06-DIVERGENCIA-MOBILE-NAO-FATURADA` — mudar este `false` e o ponto unico onde se muda.
    const run = await this.repository.completeRun(actor.tenantId, runId, actor.userId, "pending_acknowledgement", {
      meterCompletion: false,
    });

    if (!run) {
      throw new ChecklistError(404, "CHECKLIST_RUN_NOT_FOUND", "checklist_run_not_found", "Checklist run not found.");
    }

    await this.audit(actor, CHECKLIST_AUDIT_ACTIONS.runDivergenceRegistered, "checklist_run", run.run.id, {
      attachmentId: attachment?.id ?? null,
      observationPresent: Boolean(input.observation.trim()),
    });

    await publishDomainEvent(
      "checklist_run.divergence_reported",
      {
        runId: run.run.id,
        templateId: run.run.templateId,
        status: run.run.status,
        attachmentId: attachment?.id ?? null,
      },
      {
        tenantId: actor.tenantId,
        actorId: actor.userId,
      },
    );

    return run;
  }

  async acknowledgeRun(
    actor: ActorContext,
    runId: string,
    input: CreateChecklistAcknowledgementInput,
  ): Promise<{
    readonly acknowledgement: ChecklistAcknowledgement;
    readonly run: RepositoryRunDetails;
  }> {
    const existing = await this.assertRunMutationScope(actor, runId);
    await this.assertRunWriteAuthorized(actor, existing.run, "checklist_runs:acknowledge");
    const yardExit = await this.assertCurrentYardExit(actor, existing);
    const signatureId = input.metadata.signatureAttachmentId;
    if (signatureId !== undefined && !existing.attachments.some((attachment) =>
      attachment.id === signatureId && attachment.metadata.purpose === "acknowledgement_signature" && attachment.mimeType === "image/png")) {
      throw new ChecklistError(422, "CHECKLIST_SIGNATURE_INVALID", "signature_attachment_invalid", "A assinatura deve pertencer a esta vistoria.");
    }

    if (existing.run.status !== "pending_acknowledgement") {
      throw new ChecklistError(409, "ACKNOWLEDGEMENT_NOT_REQUIRED", "acknowledgement_not_required", "Checklist run is not pending acknowledgement.");
    }

    // B-LEG-M02-04b-serv (E2.4, A-15): a ciência da saída é a ciência do RETIRANTE DA LIBERAÇÃO — sem
    // liberação ativa não há o que cientificar (409). Sem resolver de pátio (double de teste sem vínculo),
    // o comportamento da 04a permanece.
    if (yardExit && this.resolveYardServiceFn && !yardExit.activeRelease) {
      throw new ChecklistError(409, "YARD_EXIT_NO_ACTIVE_RELEASE", "yard_exit_no_active_release", "Yard exit acknowledgement requires an active release for this custody.");
    }
    const stampedMetadata = yardExit?.activeRelease
      ? bindToCurrentRecipient(input.metadata, yardExit.activeRelease)
      : input.metadata;
    if (yardExit) assertYardExitAcknowledgement(yardExit, input);
    if (yardExit?.activeRelease) {
      // E2.10 (A-17): se o retirante trocou DEPOIS da assinatura, a ciência não a aproveita — assina de novo.
      const signature = readResponsibleSignature(existing);
      if (signature) {
        const signatureIsCurrent = signature.recipientPartyId === yardExit.activeRelease.recipientPartyId
          && (signature.recipientVersion ?? 0) === yardExit.activeRelease.recipientVersion;
        if (!signatureIsCurrent) {
          throw new ChecklistError(409, "YARD_EXIT_SIGNATURE_RECIPIENT_CHANGED", "yard_exit_signature_recipient_changed", "The release recipient changed after the signature; collect the signature again.");
        }
      }
    }
    // E2.10: o servidor carimba a ciência com os valores da liberação ativa (o corpo não manda no vínculo).
    const stampedInput = yardExit?.activeRelease
      ? {
          ...input,
          metadata: stampedMetadata,
        }
      : input;

    const acknowledgement = await this.repository.createAcknowledgement(actor.tenantId, runId, actor.userId, stampedInput);

    if (!acknowledgement) {
      throw new ChecklistError(404, "CHECKLIST_RUN_NOT_FOUND", "checklist_run_not_found", "Checklist run not found.");
    }

    // B-O6R-06 / EMENDA E1.2 — a CIENCIA fecha a vistoria que ja entrou em `pending_acknowledgement`.
    // Quando ela veio de `service.completeRun(hasDivergence=true)`, a unidade JA foi faturada la (e a
    // chave estavel deduplicaria de todo modo); quando veio de `registerDivergence`, a trilha vale 0.
    // Nos dois casos a ciencia NAO fatura — como hoje.
    // B-LEG-M02-04b-serv (A-12): na saída ligada, o status final SEGUE A DIVERGÊNCIA — sem divergência a
    // ciência fecha em `completed`; com divergência, em `completed_with_divergence`. As demais runs mantêm
    // o status fixo de hoje.
    const exitDivergence = yardExit
      ? yardExit.comparison.state === "comparable" && yardExit.comparison.differences.length > 0
      : true;
    const finalStatus = yardExit?.activeRelease && !exitDivergence ? "completed" : "completed_with_divergence";
    const run = await this.repository.completeRun(actor.tenantId, runId, actor.userId, finalStatus, {
      meterCompletion: false,
    });

    if (!run) {
      throw new ChecklistError(404, "CHECKLIST_RUN_NOT_FOUND", "checklist_run_not_found", "Checklist run not found.");
    }

    await this.audit(actor, CHECKLIST_AUDIT_ACTIONS.runAcknowledged, "checklist_run", run.run.id, {
      acknowledgementId: acknowledgement.id,
    });

    await publishDomainEvent(
      "checklist_run.acknowledgement_created",
      {
        runId: run.run.id,
        templateId: run.run.templateId,
        status: run.run.status,
        acknowledgementId: acknowledgement.id,
      },
      {
        tenantId: actor.tenantId,
        actorId: actor.userId,
      },
    );

    return {
      acknowledgement,
      run,
    };
  }

  /**
   * B-LEG-M02-04b-serv (E2.3, A-18/CA-09): na saída LIGADA a uma liberação ativa, concluir exige a resposta
   * de assinatura `responsible` nesta mesma vistoria — `signed` com a IMAGEM anexada NA PRÓPRIA RUN e NO
   * PRÓPRIO COMPONENTE (a reabertura copia a resposta com o id velho e NÃO copia o anexo; id de outra
   * run/componente não é prova), ou `refused` (a recusa documentada se valida na ciência: motivo + duas
   * testemunhas). Sem a resposta, ou com imagem ausente/estrangeira: 422.
   */
  private async assertYardExitRecipientSignature(
    actor: ActorContext,
    existing: RepositoryRunDetails,
  ): Promise<void> {
    const template = await this.repository.getTemplateForRun(actor.tenantId, existing.run.templateId);
    for (const answer of existing.answers) {
      const signature = parseChecklistSignatureAnswer(answer.value);
      if (!signature || signature.role !== "responsible") continue;
      if (signature.status === "refused") return;
      const component = (template?.components ?? []).find((item) => item.id === answer.componentId);
      if (!component) break;
      const signatureAttachment = existing.attachments.find((item) => item.id === signature.attachmentId && item.componentId === component.id);
      if (signatureAttachment) return;
      break;
    }
    throw new ChecklistError(
      422,
      "YARD_EXIT_RECIPIENT_SIGNATURE_REQUIRED",
      "yard_exit_recipient_signature_required",
      "A saída vinculada à liberação exige a assinatura de quem retira (ou a recusa documentada) nesta vistoria.",
    );
  }

  private async assertCurrentYardExit(
    actor: ActorContext,
    details: RepositoryRunDetails,
  ): Promise<YardExitWriteContext | undefined> {
    if (details.run.role !== "custody_exit") return undefined;
    if (details.run.relatedEntityType !== "impound_process" || !details.run.relatedEntityId) {
      throw new ChecklistError(409, "YARD_EXIT_INVALID", "yard_exit_invalid", "Yard exit inspection is not linked to a custody process.");
    }
    const current = await this.repository.getCurrentYardExitRun({
      tenantId: actor.tenantId,
      processId: details.run.relatedEntityId,
    });
    if (!current || current.run.id !== details.run.id) {
      throw new ChecklistError(409, "YARD_EXIT_NOT_CURRENT", "yard_exit_not_current", "Only the current yard exit inspection can be changed.");
    }
    if (!this.resolveYardServiceFn) {
      return {
        comparison: {
          entryRunId: null,
          exitRunId: details.run.id,
          entryStatus: null,
          exitStatus: details.run.status,
          state: "missing_entry",
          differences: [],
          acknowledgementStatus: "not_required",
        },
      };
    }
    const yard = await this.resolveYardServiceFn();
    return yard.getYardExitWriteContext(
      { ...actor, roles: actor.roles ?? [], permissions: actor.permissions ?? [] },
      details.run.relatedEntityId,
      details.run.id,
    );
  }

  private async audit(
    actor: ActorContext,
    action: Parameters<ChecklistRepository["createAuditEvent"]>[0]["action"],
    entity: string,
    entityId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await this.repository.createAuditEvent({
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      action,
      entity,
      entityId,
      metadata,
    });
  }

  // O multipart usa a mesma autorização antes de ler o arquivo e ao validar o componente antes da gravação.
  async assertRunAttachmentWrite(actor: ActorContext, runId: string): Promise<ChecklistRun> {
    const { run } = await this.assertRunMutationScope(actor, runId);
    await this.assertRunWriteAuthorized(actor, run, "checklist_runs:update");
    assertChecklistRunFieldWritable(run);
    return run;
  }

  private async assertRunComponent(actor: ActorContext, runId: string, componentId: string): Promise<ChecklistTemplateComponent> {
    const run = await this.assertRunAttachmentWrite(actor, runId);
    const template = await this.repository.getTemplateForRun(actor.tenantId, run.templateId);
    const component = template?.components.find((item) => item.id === componentId);

    if (!component) {
      throw new ChecklistError(404, "CHECKLIST_COMPONENT_NOT_FOUND", "checklist_component_not_found", "Checklist component not found.");
    }
    return component;
  }

  private async resolveWorkOrderService(): Promise<WorkOrderService> {
    if (this.resolveWorkOrderServiceFn) {
      return this.resolveWorkOrderServiceFn();
    }
    const { createDefaultWorkOrderService } = await import("../work-orders/work-order.service.js");
    return createDefaultWorkOrderService();
  }
}

function assertTemplateStatusUsesDedicatedEndpoint(status: UpdateChecklistTemplateInput["status"]): void {
  if (status === "published") {
    throw new ChecklistError(409, "CHECKLIST_STATUS_REQUIRES_PUBLISH", "status_requires_publish_endpoint", "Publique o modelo pela ação Publicar.");
  }
  if (status === "archived") {
    throw new ChecklistError(409, "CHECKLIST_STATUS_REQUIRES_DELETE", "status_requires_delete_endpoint", "Arquive o modelo pela ação Excluir.");
  }
}

/** Uma sessão de pessoa sempre chega com papel ou permissão; o chamador interno, não. */
function isRequestActor(actor: ActorContext): boolean {
  return (actor.roles?.length ?? 0) > 0 || (actor.permissions?.length ?? 0) > 0;
}

/**
 * F21 — o alvo da vistoria nasce inteiro (tipo e identificador) e é um que o servidor confere: a OS, em `createRun`;
 * a custódia, só pela porta de pátio, que valida o processo e declara a fase. Vistoria avulsa segue sem alvo.
 */
function assertRunTarget(input: Pick<CreateChecklistRunInput, "relatedEntityType" | "relatedEntityId"> & { readonly role?: ChecklistRunRole }): void {
  const { relatedEntityType: type, relatedEntityId: id, role } = input;
  if (type === undefined && id === undefined) return;
  const custody = type === "impound_process" && (role === "custody_yard" || role === "custody_exit");
  if (type && id && (type === "work_order" || custody)) return;
  throw new ChecklistError(
    422,
    "CHECKLIST_RUN_TARGET_INVALID",
    "checklist_run_target_invalid",
    "Informe a ordem de serviço da vistoria. A vistoria de pátio é aberta pela tela da custódia.",
  );
}

// B-WO-LEITURA — o 404 da vistoria, num lugar só: o `getRun` (id inexistente) e a porta de leitura (`assertRunReadScope`,
// vistoria cuja OS não é do papel de campo) lançam ESTE erro, e o alheio não tem como divergir do inexistente.
function checklistRunNotFoundError(): ChecklistError {
  return new ChecklistError(404, "CHECKLIST_RUN_NOT_FOUND", "checklist_run_not_found", "Checklist run not found.");
}

// B-LEG-M02-15c (T-15c-R3) — a recusa da reabertura de vistoria histórica, num lugar só: 409 com o código e a
// razão aprovados no plano. Distinta do 404 do `getRun` (inexistente/alheia) e das recusas de estado
// (already_reopened, template_archived): aqui a run existe, é alcançável e está concluída, mas é prova do
// sistema antigo e não pode ser reaberta.
function legacyHistoricalRunReadOnly(): ChecklistError {
  return new ChecklistError(409, "CHECKLIST_RUN_HISTORICAL", "legacy_historical_run_read_only", "Vistoria do sistema antigo não pode ser reaberta.");
}

// d15colsrv (F2)
function collectionExecutionPermissionRequired(): ChecklistError {
  return new ChecklistError(403, "COLLECTION_EXECUTION_PERMISSION_REQUIRED", "collection_execution_permission_required", "A vistoria de coleta/entrega pela web só pode ser executada pelo Gestor de unidade para cima.");
}

function collectionJustificationRequired(): ChecklistError {
  return new ChecklistError(409, "COLLECTION_JUSTIFICATION_REQUIRED", "collection_justification_required", "A vistoria de coleta/entrega pela web exige justificativa de por que não foi feita no local.");
}

function collectionExecutionEmptyRunRequired(): ChecklistError {
  return new ChecklistError(422, "COLLECTION_EXECUTION_EMPTY_RUN_REQUIRED", "collection_execution_empty_run_required", "A criação da vistoria de coleta/entrega pela web aceita apenas execução vazia; registre a justificativa antes da primeira resposta.");
}

function collectionJustificationNotApplicable(): ChecklistError {
  return new ChecklistError(409, "COLLECTION_JUSTIFICATION_NOT_APPLICABLE", "collection_justification_not_applicable", "Esta vistoria não é de coleta/entrega.");
}

function checklistRunActionPermissionRequired(permission: string): ChecklistError {
  return new ChecklistError(403, "CHECKLIST_RUN_ACTION_PERMISSION_REQUIRED", "checklist_run_action_permission_required", `A ação exige a permissão ${permission}.`);
}

function toWorkOrderActor(actor: ActorContext): WorkOrderActorContext {
  return {
    tenantId: actor.tenantId,
    userId: actor.userId,
    roles: actor.roles ?? [],
    permissions: actor.permissions ?? [],
  };
}

const memoryRepository = new InMemoryChecklistRepository();
let defaultServicePromise: Promise<ChecklistService> | undefined;

/** Etapa é obrigatória; a de pátio sem tipo de veículo nunca seria encontrada pela custódia. */
function completeApplicabilityRule(rule: ApplicabilityRuleRequest): DeclaredApplicabilityRule {
  const role = rule.role;
  if (!role || ((role === "custody_yard" || role === "custody_exit") && !rule.vehicleInspectionType)) {
    throw checklistApplicabilityIncompleteError();
  }
  return {
    role,
    vehicleInspectionType: rule.vehicleInspectionType,
    yardId: rule.yardId,
    serviceType: rule.serviceType,
    serviceCatalogId: rule.serviceCatalogId,
    customerId: rule.customerId,
  };
}

// Em memória não há a regra do administrador sem alcance gravado: sem linha nenhuma vale a organização inteira.
async function memoryReach(actor: ActorContext): Promise<EffectiveUserAccessScope> {
  const store = await createDefaultUserAccessScopeStore();
  const rows = await store.listByUserForTenant(actor.userId, actor.tenantId);
  return rows.length === 0
    ? resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }])
    : resolveActorAccessScope(store, actor);
}

export function createMemoryChecklistService(): ChecklistService {
  const scopeReader: UserAccessScopeReader = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
  const custodyProcess = new ImpoundService(getMemoryImpoundRepositoryForTests(), undefined, scopeReader);
  return new ChecklistService(memoryRepository, undefined, undefined, memoryReach, scopeReader, custodyProcess);
}

export async function createDefaultChecklistService(): Promise<ChecklistService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryChecklistService();
  }

  defaultServicePromise ??= import("../../database/prisma.js").then(({ prisma }) => buildPrismaChecklistService(prisma));

  return defaultServicePromise;
}

export function resetChecklistRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

/**
 * B-LEG-M02-04b-serv — a MESMA instância em memória que `createMemoryChecklistService` usa: o porto derivado
 * da liberação em memória (release.service) e os testes de integração em memória lêem as runs por aqui, para
 * que GET derivado, comparação e consume vejam exatamente o mesmo estado (A-14).
 */
export function getMemoryChecklistRepositoryForTests(): InMemoryChecklistRepository {
  return memoryRepository;
}

export async function buildPrismaChecklistService(client: PrismaClient): Promise<ChecklistService> {
  const [
    { RlsPrismaChecklistRepository }, { RlsUserAccessScopeRepository }, { RlsPrismaImpoundRepository },
    { RlsPrismaBranchRepository }, { buildPrismaImpoundChecklistLinkService },
  ] = await Promise.all([
    import("./checklist-prisma.repository.js"),
    import("../core-saas/repositories/user-access-scope.repository.js"),
    import("../impound/impound-prisma.repository.js"),
    import("../branches/branch-prisma.repository.js"),
    import("../impound/impound.checklist-link.service.js"),
  ]);
  const scopeReader: UserAccessScopeReader | undefined = new RlsUserAccessScopeRepository(client); // segrecorte:F12 wire
  const custodyProcess = new ImpoundService(
    new RlsPrismaImpoundRepository(client), undefined, scopeReader,
    undefined, undefined, new RlsPrismaBranchRepository(client),
  );
  const linkService = await buildPrismaImpoundChecklistLinkService(client);
  return new ChecklistService(
    new RlsPrismaChecklistRepository(client),
    undefined,
    async () => linkService,
    (actor) => resolveActorReach({ tenantId: actor.tenantId, actorUserId: actor.userId }),
    scopeReader,
    custodyProcess,
  );
}

export type ChecklistRunDetailsDto = {
  readonly run: ChecklistRun;
  readonly answers: readonly ChecklistRunAnswer[];
  readonly attachments: readonly ChecklistAttachment[];
  readonly markers: readonly ChecklistMarker[];
  readonly acknowledgements: readonly ChecklistAcknowledgement[];
};

/**
 * Violação de chave estrangeira do Postgres (23503 / Prisma P2003). Detecta pelo CÓDIGO, não pela
 * mensagem — texto de erro muda entre versões, código não. Usado para traduzir a recusa de apagar
 * um componente já respondido em erro de negócio (409), em vez de vazar SQL para a tela.
 */
function isForeignKeyViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return code === "P2003" || code === "23503";
}

/**
 * B-O6R-07b — recusa neutra do gate → família DESTA via (plano §4). As famílias 422/503 são NOVAS aqui
 * (a via não tinha scanner), espelhando nominalmente o módulo `attachments` (Ω4C PR-01): mesmos
 * `reason`, mesma mensagem, mesma posição — nada persistido, nenhum órfão no storage.
 *
 * O `400 mime_type_not_allowed` do parser (MIME declarado) permanece e roda antes: é contrato vigente,
 * afirmado por `checklist-attachments.test.ts`, e a inconsistência com o `415`/`413` das irmãs é
 * pré-existente e declarada (`P-O6R-B07B-CODIGOS-INCONSISTENTES`, BAIXA).
 */
function toChecklistAttachmentGateError(error: unknown): unknown {
  if (!(error instanceof UploadGateError)) return error;
  const status = uploadGateStatus(error.kind);
  if (status === 422) {
    return new ChecklistError(422, "CHECKLIST_ATTACHMENT_REJECTED", "evidence_rejected", "Attachment failed the malware scan.");
  }
  if (status === 503) {
    return new ChecklistError(503, "CHECKLIST_ATTACHMENT_SCAN_UNAVAILABLE", "scan_unavailable", "Attachment scanner is unavailable; retry later.");
  }
  return new ChecklistError(415, "CHECKLIST_ATTACHMENT_UNSUPPORTED_MEDIA_TYPE", error.kind, error.detail);
}
