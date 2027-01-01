import { env } from "../../config/env.js";
import { canAccessScopedResource, resolveEffectiveActorAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import {
  createDefaultNotificationService,
  createMemoryNotificationService,
  recordNotificationUsage,
  type NotificationService,
} from "../notifications/notification.service.js";
import type { CreateNotificationInput, Notification } from "../notifications/notification.types.js";
import {
  getMemoryApprovalRepository,
  readMemoryApprovalAudit,
  type ApprovalRepository,
} from "./approval.repository.js";
import type {
  ApprovalActorContext,
  ApprovalAuditContext,
  ApprovalAuditEvent,
  ApprovalEntityType,
  DecideOperationalApprovalInput,
  OperationalApproval,
  RequestOperationalApprovalInput,
} from "./approval.types.js";
import { APPROVAL_ENTITY_TYPES, ApprovalError } from "./approval.types.js";
import type { WorkOrderService } from "./work-order.service.js";
import { actorReadsAssignedOnly, WorkOrderError, type WorkOrderAssignedToActorScope, type WorkOrderYardReadScope } from "./work-order.types.js";

/** B-WO-LEITURA — a porta de leitura da OS, injetada (import preguiçoso do serviço de OS, como `checklist.service`). */
export type ApprovalReadScope = {
  readScopeFor(actor: ApprovalActorContext): Promise<WorkOrderAssignedToActorScope | undefined>;
  recordNumberFor?(actor: ApprovalActorContext, workOrderId: string): Promise<string | undefined>;
  canRead(actor: ApprovalActorContext, workOrderId: string): Promise<boolean>;
  // B-SEG-OS-PATIO (F2) — o recorte por pátio do ator, e destas OS as que ele lê (`undefined` = sem recorte).
  yardReadScopeFor(actor: ApprovalActorContext): Promise<WorkOrderYardReadScope | undefined>;
  readableWorkOrderIds(actor: ApprovalActorContext, workOrderIds: readonly string[]): Promise<ReadonlySet<string> | undefined>;
};

type AllowLegacyInclusionSelfApproval = (actor: ApprovalActorContext, approval: OperationalApproval) => Promise<boolean>;

export class ApprovalService {
  constructor(
    private readonly repository: ApprovalRepository,
    private readonly notifications?: NotificationService,
    private readonly readScope?: ApprovalReadScope,
    private readonly allowLegacyInclusionSelfApproval?: AllowLegacyInclusionSelfApproval,
    private readonly purchaseScopes?: UserAccessScopeReader,
  ) {}

  async request(input: RequestOperationalApprovalInput): Promise<OperationalApproval> {
    assertEntityType(input.entityType);
    const pendingReason = requiredText(input.pendingReason, "pendingReason");
    // B-APROVACOES-DURAVEIS — a trilha do pedido é do repositório: em memória, o vetor de sempre; em banco, a linha
    // `approval.requested` em audit_logs, na mesma transação da linha da aprovação.
    return this.repository.request({ ...input, pendingReason });
  }

  async listPending(actor: ApprovalActorContext, query: Record<string, unknown> = {}): Promise<readonly OperationalApproval[]> {
    const canRead = await this.readFilterFor(actor); // B-WO-LEITURA:aprovacao-lista
    const approvals = await this.repository.listPending({
      tenantId: actor.tenantId,
      workOrderId: optionalText(query.work_order_id ?? query.workOrderId),
    });
    const entityVisible = await this.withinPurchaseYards(actor, approvals.filter((approval) => canReadApprovalEntity(actor, approval)));
    if (!canRead) return this.withRecordNumbers(actor, await this.withinYards(actor, entityVisible)); // OS-PATIO:aprovacao-lista
    const visible: OperationalApproval[] = [];
    for (const approval of entityVisible) if (approval.workOrderId && (await canRead(approval.workOrderId))) visible.push(approval);
    return this.withRecordNumbers(actor, visible);
  }

  async get(actor: ApprovalActorContext, approvalId: string): Promise<OperationalApproval> {
    const canRead = await this.readFilterFor(actor); // o escopo resolve ANTES do findById (S-W3, Emenda 2 §5.5)
    const approval = await this.repository.findById(actor.tenantId, approvalId);
    if (!approval) throw approvalNotFoundError();
    if (!canReadApprovalEntity(actor, approval)) throw approvalNotFoundError();
    if ((await this.withinPurchaseYards(actor, [approval])).length === 0) throw approvalNotFoundError();
    if (canRead && !(approval.workOrderId && (await canRead(approval.workOrderId)))) throw approvalNotFoundError(); // B-WO-LEITURA:aprovacao-detalhe
    if (!canRead && (await this.withinYards(actor, [approval])).length === 0) throw approvalNotFoundError(); // OS-PATIO:aprovacao-detalhe
    return { ...approval, recordNumber: await this.recordNumberFor(actor, approval.workOrderId) };
  }

  private async withRecordNumbers(
    actor: ApprovalActorContext,
    approvals: readonly OperationalApproval[],
  ): Promise<readonly OperationalApproval[]> {
    if (!this.readScope?.recordNumberFor) return approvals;
    const numbers = new Map<string, Promise<string | undefined>>();
    return Promise.all(approvals.map(async (approval) => {
      const id = approval.workOrderId;
      if (!id) return approval;
      let number = numbers.get(id);
      if (!number) {
        number = this.recordNumberFor(actor, id);
        numbers.set(id, number);
      }
      return { ...approval, recordNumber: await number };
    }));
  }

  private async recordNumberFor(actor: ApprovalActorContext, workOrderId: string | undefined) {
    if (!workOrderId) return undefined;
    return this.readScope?.recordNumberFor?.(actor, workOrderId);
  }

  /**
   * B-WO-LEITURA — `undefined` para quem não é do campo (o pátio dele se confere em `withinYards`); para o campo, a função memoizada por OS. Sem a
   * dependência: 503 fail-closed, como a lista de OS. `readScopeFor` é chamado aqui para que a falha do resolvedor
   * (503) nasça ANTES de qualquer leitura — inexistente e alheia respondem igual também nessa janela.
   */
  private async readFilterFor(actor: ApprovalActorContext): Promise<((workOrderId: string) => Promise<boolean>) | undefined> {
    const readScope = this.readScope;
    const assignedOnly = actorReadsAssignedOnly(actor);
    if (!readScope && !assignedOnly && env.CORE_SAAS_PERSISTENCE !== "prisma") return undefined; // em memória não há alcance gravado
    if (!readScope) {
      throw new ApprovalError(503, "APPROVAL_SCOPE_UNAVAILABLE", "scope_resolver_unavailable", "Não foi possível montar as suas aprovações agora. Tente de novo.");
    }
    if (!assignedOnly) {
      await readScope.yardReadScopeFor(actor); // a falha do alcance também nasce antes de qualquer leitura
      return undefined;
    }
    await readScope.readScopeFor(actor);
    const memo = new Map<string, Promise<boolean>>();
    return (workOrderId) => memo.get(workOrderId) ?? memo.set(workOrderId, readScope.canRead(actor, workOrderId)).get(workOrderId)!;
  }

  /** B-SEG-OS-PATIO (F2) — tira a aprovação de OS que a pessoa não lê. A que não tem OS fica: não é desta regra. */
  private async withinYards(actor: ApprovalActorContext, approvals: readonly OperationalApproval[]): Promise<readonly OperationalApproval[]> {
    const workOrderIds = [...new Set(approvals.flatMap((approval) => approval.workOrderId ?? []))];
    const readable = workOrderIds.length > 0 ? await this.readScope?.readableWorkOrderIds(actor, workOrderIds) : undefined;
    return readable ? approvals.filter((approval) => !approval.workOrderId || readable.has(approval.workOrderId)) : approvals;
  }

  // Compras usam o pátio GRAVADO do documento e o mesmo alcance canônico das suas portas específicas.
  // A decisão começa em get(): fora do alcance não grava decisão, trilha nem aviso.
  private async withinPurchaseYards(actor: ApprovalActorContext, approvals: readonly OperationalApproval[]): Promise<readonly OperationalApproval[]> {
    if (!approvals.some(row => row.entityType === "purchase_order" || row.entityType === "purchase_quote")) return approvals;
    const reader = this.purchaseScopes ?? await defaultPurchaseScopes();
    const scope = await resolveEffectiveActorAccessScope(reader, actor);
    const visible: OperationalApproval[] = [];
    for (const approval of approvals) {
      if (approval.entityType !== "purchase_order" && approval.entityType !== "purchase_quote") {
        visible.push(approval);
        continue;
      }
      const document = await this.repository.findEntityYard(actor.tenantId, approval.entityType, approval.entityId);
      if (document && canAccessScopedResource(scope, { yardId: document.yardId })) visible.push(approval);
    }
    return visible;
  }

  approve(actor: ApprovalActorContext, approvalId: string, body: Record<string, unknown>, context?: ApprovalAuditContext) {
    return this.decide(
      actor,
      {
        tenantId: actor.tenantId,
        approvalId,
        actorUserId: actor.userId,
        decision: "approved",
        note: optionalText(body.note),
      },
      context,
    );
  }

  reject(actor: ApprovalActorContext, approvalId: string, body: Record<string, unknown>, context?: ApprovalAuditContext) {
    return this.decide(
      actor,
      {
        tenantId: actor.tenantId,
        approvalId,
        actorUserId: actor.userId,
        decision: "rejected",
        reason: requiredText(body.reason, "reason"),
      },
      context,
    );
  }

  private async decide(
    actor: ApprovalActorContext,
    input: DecideOperationalApprovalInput,
    context?: ApprovalAuditContext,
  ): Promise<OperationalApproval> {
    const current = await this.get(actor, input.approvalId);

    // B-LEG-M14-03 / B-LEG-M14-03P — exportação e promoção do arquivo exigem OUTRO administrador da
    // organização. A rota genérica não pode transformar `work_orders:approve` de manager em poder para
    // retirar o arquivo nem para reabri-lo como trabalho vivo (decisão 12 do M14: outro administrador aprova).
    if (
      (current.entityType === "legacy_archive_export" || current.entityType === "legacy_archive_promotion") &&
      !actor.roles.includes("tenant_admin")
    ) {
      throw new ApprovalError(403, "FORBIDDEN", "tenant_admin_required", "Apenas outro administrador da organização pode decidir esta solicitação do arquivo.");
    }

    // B-O6R-07a (Ω6R-SEC-002, §3.2) — SEGREGAÇÃO DE FUNÇÃO: quem PEDIU não decide. Vale para approve E
    // reject (rejeitar a própria pendência também encerra o controle sem segundo par de olhos).
    //
    // ORDEM DELIBERADA — este teste vem ANTES do 409 `approval_already_decided`. Autorização primeiro:
    // o solicitante recebe a MESMA resposta (403) esteja a pendência aberta ou já decidida, e não
    // aprende pelo código de erro em que estado ela está. Se o 409 viesse antes, uma varredura do
    // próprio solicitante distinguiria "pendente" de "decidida" — vazamento pequeno, mas gratuito.
    //
    // A comparação é por `requestedByUserId` (o agregado já o carrega — approval.types.ts). Nenhum campo
    // novo, nenhuma migração.
    if (actor.userId === current.requestedByUserId) {
      const allowed =
        input.decision === "approved" &&
        current.entityType === "legacy_archive_promotion" &&
        await this.allowLegacyInclusionSelfApproval?.(actor, current);
      if (!allowed) return this.denySelfDecision(current, input, context);
    }

    // R7 — o envio pode ter sido feito por outra pessoa. A autoria vem do registro original da compra.
    if (current.entityType === "purchase_order" || current.entityType === "purchase_quote") {
      const creatorUserId = await this.repository.findEntityCreator(current.tenantId, current.entityType, current.entityId);
      if (creatorUserId === null) throw approvalNotFoundError();
      if (actor.userId === creatorUserId) {
        return this.denySelfDecision(current, input, context);
      }
    }

    // B-FROTA-COMPRAS (c), EMENDA 18/12 (CA-04b, P1) — o pedido de compra gera contas a pagar: só o papel `finance` OU o
    // administrador da organização (`tenant_admin`) decide (aprovar E rejeitar). Fica DENTRO de decide(), então cobre a
    // rota do pedido e a genérica /approvals. Vem DEPOIS da segregação (o solicitante, mesmo finance/tenant_admin, recebe
    // `self_decision`) e ANTES do 409: quem não pode decidir não aprende o estado da pendência.
    if (requiresFinanceDecision(current) && !actor.roles.includes("finance") && !actor.roles.includes("tenant_admin")) {
      throw new ApprovalError(403, "FINANCE_APPROVAL_REQUIRED", "finance_approval_required", "Apenas o financeiro ou o administrador da organização decide este pedido de compra.");
    }

    // B-FROTA-COMPRAS (b), EMENDA 18/12 (EM-1.3) — a cotação se decide por quem tem `purchase_quotes:approve` (baseline,
    // sem o portão finance). A rota genérica /approvals exige só `work_orders:approve`; sem esta linha ela decidiria a
    // cotação por fora da chave da cotação.
    if (current.entityType === "purchase_quote" && !actor.permissions.includes("purchase_quotes:approve")) {
      throw new ApprovalError(403, "FORBIDDEN", "purchase_quote_approve_required", "Você não tem permissão para decidir esta cotação de compra.");
    }
    // D-DONO-0101: Financeiro só entra quando existir o limite de gasto persistido.
    // O gestor do grupo já usa tenant_admin na organização; manager não identifica o gestor pai.
    if (current.entityType === "purchase_quote" && !actor.roles.includes("tenant_admin")) {
      throw new ApprovalError(403, "FORBIDDEN", "purchase_quote_spending_limit_required", "Até existir o limite de gasto, a cotação é decidida pelo administrador ou gestor do grupo.");
    }

    if (current.status !== "pending_approval") {
      throw new ApprovalError(
        409,
        "APPROVAL_ALREADY_DECIDED",
        "approval_already_decided",
        "Approval already has a final decision.",
      );
    }

    // B-APROVACOES-DURAVEIS — o CAS: grava só se ainda estiver pendente. Casou 0 linhas → relê: não existe é 404; existe
    // (outro decisor chegou antes) é 409 `approval_already_decided`. A trilha da decisão é do repositório.
    // O aviso a quem pediu nasce com a decisão: se ele falhar, nada é gravado e a pessoa pode decidir de novo.
    const notifications = this.notifications;
    const issued: Notification[] = [];
    const approval = await this.repository.decide(input, context, notifications && (async (decided, write) => {
      const notice = decisionNotice(decided);
      if (write) issued.push(await write(notice));
      else await notifications.createNotification(notice);
    }));
    if (!approval) {
      const reread = await this.repository.findById(input.tenantId, input.approvalId);
      if (!reread) {
        throw approvalNotFoundError();
      }
      throw new ApprovalError(
        409,
        "APPROVAL_ALREADY_DECIDED",
        "approval_already_decided",
        "Approval already has a final decision.",
      );
    }

    for (const notice of issued) recordNotificationUsage(notice); // o consumo se registra depois do commit
    return { ...approval, recordNumber: current.recordNumber };
  }

  private async denySelfDecision(
    approval: OperationalApproval,
    input: DecideOperationalApprovalInput,
    context?: ApprovalAuditContext,
  ): Promise<never> {
    // A recusa é gravada antes do 403. Uma falha na trilha propaga o erro de gravação.
    await this.repository.recordDenied({ approval, actorUserId: input.actorUserId, decision: input.decision }, context); // B-APROV:trilha-recusa
    throw new ApprovalError(403, "APPROVAL_SELF_DECISION", "self_decision", "The requester cannot decide their own approval.");
  }
}

function decisionNotice(approval: OperationalApproval): CreateNotificationInput {
  const approved = approval.status === "approved";
  return {
    tenantId: approval.tenantId,
    recipientUserId: approval.requestedByUserId,
    type: `approval.${approval.status}`,
    title: approved ? "Aprovação registrada" : "Reprovação registrada",
    message: approved ? "A aprovação operacional foi registrada." : "A aprovação operacional foi reprovada.",
    severity: approved ? "success" : "warning",
    sourceType: approval.entityType,
    sourceId: approval.entityId,
    actionUrl: approval.workOrderId ? `/work-orders/${approval.workOrderId}` : undefined,
    idempotencyKey: `${approval.id}:${approval.status}`,
    metadata: { approval_id: approval.id, status: approval.status },
  };
}

async function defaultPurchaseScopes(): Promise<UserAccessScopeReader> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return (await import("../core-saas/services/user-access-scope.service.js")).getMemoryUserAccessScopeStoreForTests();
  }
  const { prisma } = await import("../../database/prisma.js");
  const { RlsUserAccessScopeRepository } = await import("../core-saas/repositories/user-access-scope.repository.js");
  return new RlsUserAccessScopeRepository(prisma);
}

const memoryRepository = getMemoryApprovalRepository();
let defaultServicePromise: Promise<ApprovalService> | undefined;

export function createMemoryApprovalService(): ApprovalService {
  return new ApprovalService(memoryRepository, createMemoryNotificationService(), createWorkOrderReadScope());
}

/**
 * B-WO-LEITURA — a porta de leitura da OS para as aprovações: `readScopeFor` e `canRead` = `getForRead` sem erro
 * (`WorkOrderError` 404/400 → `false`; o resto sobe, fail-closed). Sem o serviço, o padrão por import preguiçoso
 * (`createDefaultWorkOrderService`), como `checklist.service` faz com `resolveWorkOrderService`.
 */
export function createWorkOrderReadScope(service?: WorkOrderService): ApprovalReadScope {
  const resolve = async (): Promise<WorkOrderService> =>
    service ?? (await (await import("./work-order.service.js")).createDefaultWorkOrderService());
  return {
    readScopeFor: async (actor) => (await resolve()).readScopeFor(actor),
    yardReadScopeFor: async (actor) => (await resolve()).yardReadScopeFor(actor),
    readableWorkOrderIds: async (actor, workOrderIds) => (await resolve()).readableWorkOrderIds(actor, workOrderIds),
    recordNumberFor: async (actor, workOrderId) => {
      try {
        return (await (await resolve()).getForRead(actor, workOrderId)).code;
      } catch (error) {
        if (error instanceof WorkOrderError && (error.statusCode === 404 || error.statusCode === 400)) return undefined;
        throw error;
      }
    },
    canRead: async (actor, workOrderId) => {
      try {
        await (await resolve()).getForRead(actor, workOrderId);
        return true;
      } catch (error) {
        if (error instanceof WorkOrderError && (error.statusCode === 404 || error.statusCode === 400)) return false;
        throw error;
      }
    },
  };
}

export async function createDefaultApprovalService(): Promise<ApprovalService> {
  defaultServicePromise ??= createRuntimeApprovalService();
  return defaultServicePromise;
}

export function resetApprovalRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

export function getApprovalAuditEventsForTests(): readonly ApprovalAuditEvent[] {
  return readMemoryApprovalAudit();
}

// B-APROVACOES-DURAVEIS — a escolha por `CORE_SAAS_PERSISTENCE`, como o serviço de OS: `prisma` grava na tabela
// `operational_approvals` (isolada por organização); qualquer outro valor usa a memória do processo.
export async function createRuntimeApprovalService(
  allowInclusion?: AllowLegacyInclusionSelfApproval,
): Promise<ApprovalService> {
  const repository: ApprovalRepository =
    env.CORE_SAAS_PERSISTENCE === "prisma" ? await (await import("./approval-prisma.repository.js")).createPrismaApprovalRepository() : memoryRepository; // B-APROV:fabrica-runtime
  return new ApprovalService(
    repository,
    await createDefaultNotificationService(),
    createWorkOrderReadScope(),
    env.CORE_SAAS_PERSISTENCE === "prisma" ? async (actor, approval) => {
      const { readLegacyArchiveInclusionApprovalReference } = await import("../legacy-archive/legacy-archive.audit.js");
      if (!readLegacyArchiveInclusionApprovalReference(approval.entityId)) return false;
      if (allowInclusion) return allowInclusion(actor, approval);
      const { createDefaultLegacyArchivePromotionService } = await import("../legacy-archive/legacy-archive-promotion.service.js");
      return (await createDefaultLegacyArchivePromotionService()).canSelfApproveInclusion(actor, approval);
    } : undefined,
  );
}

// B-WO-LEITURA — o 404 da aprovação, num lugar só: o inexistente e a que não é do papel de campo lançam ESTE erro.
function approvalNotFoundError(): ApprovalError {
  return new ApprovalError(404, "APPROVAL_NOT_FOUND", "not_found", "Approval was not found.");
}

function assertEntityType(value: string): asserts value is ApprovalEntityType {
  if (!APPROVAL_ENTITY_TYPES.includes(value as ApprovalEntityType)) {
    throw new ApprovalError(400, "APPROVAL_INVALID", "invalid_entity_type", "entityType is invalid.");
  }
}

function requiredText(value: unknown, field: string): string {
  const normalized = optionalText(value);
  if (!normalized) {
    throw new ApprovalError(400, "APPROVAL_INVALID", "required_field", `${field} is required.`);
  }
  return normalized;
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * B-FROTA-COMPRAS, EMENDA 18/12 (EM-1.2) — todo pedido de compra gera contas a pagar (o recebimento cria o título), então
 * toda pendência `purchase_order` exige o papel `finance` ou o administrador da organização. Exceção só por emenda futura.
 */
export function requiresFinanceDecision(approval: Pick<OperationalApproval, "entityType">): boolean {
  return approval.entityType === "purchase_order";
}

function canReadApprovalEntity(actor: ApprovalActorContext, approval: OperationalApproval): boolean {
  // B-FROTA-COMPRAS (b)/(c) — a pendência de compra só aparece a quem lê o módulo dela (lista e detalhe).
  if (approval.entityType === "purchase_order") return actor.permissions.includes("purchase_orders:read");
  if (approval.entityType === "purchase_quote") return actor.permissions.includes("purchase_quotes:read");
  if (approval.entityType !== "legacy_archive_promotion") return true;
  if (actor.roles.includes("platform_admin") || actor.roles.includes("super_admin")) return false;
  return (
    actor.permissions.includes("legacy_archive:read") &&
    actor.permissions.includes("legacy_archive:read_yard")
  );
}
