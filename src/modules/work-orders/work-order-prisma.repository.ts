import { Prisma } from "@prisma/client";
import type { PrismaClient } from "@prisma/client";
import { dispatchChangesTechnician, dispatchStageForWorkOrder, recoveredAcceptanceEvent } from "./work-order-dispatch-stage.js";
import type { FieldDispatchStatus } from "../field-dispatch/field-dispatch.types.js";

import { withTenantRls } from "../../database/rls.js";
// B-LEG-M04-07 07e — o arredondamento monetário da casa (meio-para-cima, 2 casas) para o billingTotals.
import { roundMoney } from "../tariffs/financial-item.shape.js";
import { buildRemovalYardChangeNoticesInTx } from "../authority/authority-removal-triage.notice.js";
import { PrismaNotificationRepository } from "../notifications/notification-prisma.repository.js";
import { recordNotificationUsage } from "../notifications/notification.service.js";
import type { Notification } from "../notifications/notification.types.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { canAccessRequiredYard, resolveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { PrismaWorkOrderFinancialItemRepository } from "../work-order-financials/work-order-financial-prisma.repository.js";
import type {
  AssignWorkOrderFromDispatchInput,
  AssignWorkOrderInput,
  CancelWorkOrderWithFinancialDecisionInput,
  CancelWorkOrderWithFinancialDecisionResult,
  ChangeWorkOrderStatusInput,
  CreateWorkOrderInput,
  ListWorkOrdersInput,
  ListWorkOrdersResult,
  UpdateWorkOrderGeocodeInput,
  FreezeChecklistSnapshotInput,
  RunTowIntakeCompletionUnitInput,
  RunTowIntakeCompletionUnitResult,
  TowIntakeReceipt,
  UpdateWorkOrderInput,
  WorkOrder,
  WorkOrderAssignment,
  WorkOrderAssignmentEventInput,
  WorkOrderAssignmentWriteResult,
  WorkOrderBillingTotals,
  WorkOrderEvent,
  WorkOrderEventType,
  WorkOrderFinancialCancellationDecision,
  WorkOrderPriority,
  WorkOrderRequestSource,
  WorkOrderStatus,
} from "./work-order.types.js";
import { assertCheckinVerdictForStatus } from "./work-order.checkin.js";
import type { TowIntakePayload } from "./work-order.tow-intake.js";
import {
  assignedToActorOperatorIds,
  matchesAssignedToActor,
  hasInvoicedItemsError,
  towIntakePayloadMismatch,
  WorkOrderError,
  workOrderNotFoundError,
} from "./work-order.types.js";
import { isFirstCompletion, isWorkOrderUuid, WORK_ORDER_TERMINAL_STATUSES } from "./work-order.validators.js";
import { workOrderYardReadWhere } from "./work-order-yard-scope.js";
import { yardChangeBusyError, type ChangeWorkOrderYardUnit, type ChangeWorkOrderYardUnitInput } from "./work-order-yard-change.js";
import { EnterpriseAuditLogService } from "../core-saas/audit/audit-log.service.js";
import {
  CREATE_CODE_ATTEMPTS,
  isCreateReceiptCollision,
  isCreateWaitExpired,
  isWorkOrderCodeCollision,
  violatedUniqueKey,
  WORK_ORDER_CREATE_ACTION_TYPE,
  WorkOrderCreateAlreadyClaimedError,
  workOrderCreateBusyError,
  yardNotAvailableError,
  yardRequiredError,
  type ClaimCreateReceiptInput,
  type CompleteCreateReceiptInput,
  type ConfirmCreationYardInput,
  type WorkOrderCreateReceipt,
  type WorkOrderCreateUnit,
} from "./work-order-create-unit.js";
import { PrismaApprovalRepository } from "./approval-prisma.repository.js";
import { assertApprovalRequestOnlyOnCompletion, completionApprovalRequestInput, type ApprovalRepository } from "./approval.repository.js";
import {
  completionEventInput,
  dispatchSearchPlates,
  duplicateWorkOrderError,
  formatWorkOrderCode,
  nextWorkOrderCursor,
  mirrorColumnsFromInputs,
  mirrorColumnsFromLinks,
  type CreateWorkOrderEventInput,
  type FieldRequestUnit,
  type WorkOrderRepository,
} from "./work-order.repository.js";
import {
  assertChecklistRemovalHasActor,
  liveChecklistLinks,
  pickPrimaryChecklistLink,
  sortChecklistLinks,
  syntheticChecklistSet,
  workOrderChecklistDuplicateError,
  type ApplyWorkOrderChecklistsInput,
  type ApplyWorkOrderChecklistsResult,
  type FreezeChecklistLinkSnapshotsInput,
  type WorkOrderChecklistLink,
  type WorkOrderChecklistLinkInput,
  type WorkOrderChecklistRole,
  type WorkOrderChecklistSource,
} from "./work-order-checklists.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

function removalClaimAssignmentChanged(): WorkOrderError {
  return new WorkOrderError(409, "WORK_ORDER_CONFLICT", "work_order_changed", "The work order could not be accepted.");
}

/** P01: runs in the OS writer's transaction, after holding its row. */
async function syncDispatchStageInTx(tx: PrismaExecutor, order: WorkOrder, actorUserId?: string): Promise<void> {
  if (!["on_route", "on_site", "in_progress", "completed"].includes(order.status)) return;
  const dispatches = await tx.fieldDispatch.findMany({
    where: { tenant_id: order.tenantId, work_order_id: order.id,
      status: { in: ["assigned", "reassigned", "accepted", "on_route", "arrived", "in_service"] } },
  });
  for (const current of dispatches) {
    const profile = await tx.operatorProfile.findFirst({ where: { tenant_id: order.tenantId, user_id: current.operator_user_id }, select: { id: true } });
    if (!matchesAssignedToActor(order, { userId: current.operator_user_id, operatorProfileId: profile?.id })) continue;
    const status = dispatchStageForWorkOrder(order.status, current.status as FieldDispatchStatus);
    if (!status) continue;
    const now = new Date();
    const result = await tx.fieldDispatch.updateMany({
      where: { tenant_id: order.tenantId, id: current.id, status: current.status, operator_user_id: current.operator_user_id },
      data: { status, updated_by: actorUserId,
        on_route_at: status === "on_route" ? now : undefined, arrived_at: status === "arrived" ? now : undefined,
        in_service_at: status === "in_service" ? now : undefined, completed_at: status === "completed" ? now : undefined },
    });
    if (result.count !== 1) throw new WorkOrderError(409, "WORK_ORDER_STATUS_INVALID", "dispatch_changed_concurrently", "Dispatch changed; reload and try again.");
    await tx.fieldDispatchEvent.create({ data: {
      tenant_id: order.tenantId, dispatch_id: current.id, work_order_id: order.id,
      event_type: "field_dispatch_status_changed",
      from_status: current.status, to_status: status, actor_user_id: actorUserId,
      message: "Despacho atualizado pela evolução da ordem de serviço.", metadata: { source: "work_order" },
    } });
  }
}

// Usar o cliente da unidade de escrita para manter a derivação no mesmo commit da conclusão.
export async function deriveTowKmOnCompletion(tx: PrismaExecutor, tenantId: string, workOrderId: string): Promise<void> {
  await tx.$executeRaw`
    UPDATE work_orders
       SET tow_km_to_delivery = mileage_end - mileage_start
     WHERE tenant_id = ${tenantId}::uuid AND id = ${workOrderId}::uuid
       AND status = 'completed' AND removal_requested_at IS NOT NULL
       AND tow_km_to_delivery IS NULL
       AND mileage_start IS NOT NULL AND mileage_end IS NOT NULL
       AND mileage_end >= mileage_start
  `;
}

// O pátio da OS com o nome: o gravado nela e, nas de antes, o padrão da unidade do órgão.
const yardRef = { select: { id: true, name: true } } as const;
const withYard = { yard: yardRef, authority_unit: { select: { default_yard: yardRef } } } as const;

// B-LEG-M04-07 07e — fatia do `IN` de ids na soma do billingTotals (folga larga sob o teto de parâmetros
// do driver; o agregado é por moeda, então as fatias se somam sem distorcer).
const BILLING_TOTALS_ID_CHUNK = 5000;

export class PrismaWorkOrderRepository implements WorkOrderRepository {
  async findActorOperatorProfileId(tenantId: string, userId: string): Promise<string | undefined> {
    return (await this.client.operatorProfile.findFirst({ where: { tenant_id: tenantId, user_id: userId }, select: { id: true } }))?.id;
  }

  constructor(
    private readonly client: PrismaExecutor,
    // B-APROVACOES-DURAVEIS (plano §3.6, forma A de N1) — o repositório de aprovações construído com O MESMO cliente da
    // transação, dentro do invólucro `withTenantRls` (`RlsPrismaWorkOrderRepository.changeStatus`). Sem ele, a conclusão
    // que pede aprovação falha fechada: nunca conclui sem o pedido.
    private readonly approvals?: Pick<ApprovalRepository, "request">,
  ) {}

  async nextCode(tenantId: string): Promise<string> {
    let sequence = await this.client.workOrder.count({
      where: {
        tenant_id: tenantId,
      },
    });
    let code = "";

    do {
      sequence += 1;
      code = formatWorkOrderCode(sequence);
    } while (
      await this.client.workOrder.findUnique({
        where: {
          tenant_id_code: {
            tenant_id: tenantId,
            code,
          },
        },
        select: {
          id: true,
        },
      })
    );

    return code;
  }

  async create(input: CreateWorkOrderInput): Promise<WorkOrder> {
    try {
      return await this.insert(input);
    } catch (error) {
      // Ω3F-6 — corrida no duplicate: o unique PARCIAL é a rede atrás do pre-check do serviço.
      // Traduzido SÓ quando o alvo é a chave de idempotência: work_orders também tem unique
      // (tenant_id, code), e uma colisão de CÓDIGO (corrida do nextCode) não é "duplicate_work_order"
      // — reportá-la como replay mentiria para o cliente e esconderia a corrida do contador.
      if (isIdempotencyConflict(error)) {
        throw duplicateWorkOrderError();
      }
      if (isCreateWaitExpired(error)) throw workOrderCreateBusyError();
      throw error;
    }
  }

  // B-REQUISITOS-DE-CRIACAO (F1) — a unidade da criação. A TRANSAÇÃO é a do invólucro (`RlsPrismaWorkOrderRepository`), como
  // no pedido de campo: sem `$transaction` interno. A espera por trava tem prazo curto; passado ele, nada foi gravado.
  async runCreateUnit<T>(_tenantId: string, work: (unit: WorkOrderCreateUnit) => Promise<T>): Promise<T> {
    await this.limitLockWait();
    return work(this);
  }

  private async limitLockWait(): Promise<void> {
    await this.client.$executeRaw`SET LOCAL lock_timeout = '2000ms'`;
  }

  // O pátio foi escolhido antes da transação; aqui ele é conferido de novo, sob trava, até a OS estar gravada. Quem tira o
  // alcance ou o perfil prende a linha da pessoa, e quem desativa o pátio prende a do pátio: ou a retirada confirma antes e a
  // OS não nasce, ou ela espera a OS nascer. Ordem da casa: pátio, depois pessoa. As travas são de leitura: duas criações não
  // se esperam.
  async runYardChangeUnit<T>(): Promise<T> {
    throw new Error("The yard change unit runs only through RlsPrismaWorkOrderRepository.");
  }

  async confirmCreationYard({ tenantId, actorUserId, yardId }: ConfirmCreationYardInput): Promise<void> {
    if (!yardId) throw yardRequiredError();
    if (!isWorkOrderUuid(actorUserId)) throw yardNotAvailableError();
    try {
      await this.limitLockWait();
      const yards = await this.client.$queryRaw<Array<{ id: string }>>`SELECT id FROM yards WHERE tenant_id = ${tenantId}::uuid AND id = ${yardId}::uuid AND active = true FOR SHARE`; // OS-PATIO-CRIA:trava-patio
      if (yards.length === 0) throw yardNotAvailableError();
      const people = await this.client.$queryRaw<Array<{ id: string }>>`SELECT id FROM users WHERE tenant_id = ${tenantId}::uuid AND id = ${actorUserId}::uuid FOR SHARE`; // OS-PATIO-CRIA:trava-pessoa
      if (people.length === 0) throw yardNotAvailableError();
      const reach = await readEffectiveReachInTx(this.client, { tenantId, userId: actorUserId });
      if (!canAccessRequiredYard(reach, yardId)) throw yardNotAvailableError(); // OS-PATIO-CRIA:confirma-alcance
    } catch (error) {
      throw isCreateWaitExpired(error) ? workOrderCreateBusyError() : error;
    }
  }

  async findCreateReceipt(tenantId: string, receiptKey: string): Promise<WorkOrderCreateReceipt | undefined> {
    const receipt = await this.client.mobileActionReceipt.findUnique({
      where: { tenant_id_client_action_id: { tenant_id: tenantId, client_action_id: receiptKey } },
      select: { actor_user_id: true, result_ref: true },
    });
    return receipt ? { actorUserId: receipt.actor_user_id, resultRef: receipt.result_ref } : undefined;
  }

  // O recibo entra antes da OS: a chave única põe dois envios iguais em fila, e o segundo encontra o do primeiro.
  async claimCreateReceipt(input: ClaimCreateReceiptInput): Promise<void> {
    const data = {
      tenant_id: input.tenantId,
      client_action_id: input.receiptKey,
      actor_user_id: input.actorUserId,
      action_type: WORK_ORDER_CREATE_ACTION_TYPE,
    };
    try {
      await this.client.mobileActionReceipt.create({ data }); // OS-PATIO-CRIA:recibo
    } catch (error) {
      if (isCreateReceiptCollision(error)) throw new WorkOrderCreateAlreadyClaimedError();
      throw error;
    }
  }

  async completeCreateReceipt(input: CompleteCreateReceiptInput): Promise<void> {
    const { count } = await this.client.mobileActionReceipt.updateMany({
      where: { tenant_id: input.tenantId, client_action_id: input.receiptKey, actor_user_id: input.actorUserId, result_ref: null },
      data: { result_ref: input.resultRef, processed_at: new Date() },
    });
    if (count !== 1) throw new Error("The work order creation receipt is not pending in this transaction.");
  }

  private async insert(input: CreateWorkOrderInput): Promise<WorkOrder> {
    if (!input.yardId) throw yardRequiredError(); // OS-PATIO-CRIA:repositorio
    // CHECKLIST P1 PR-04c-A — ESPELHO na origem: com junção no create, `checklist_id`/`checklist_snapshot` são
    // DERIVADOS da linha primária, nunca do corpo. Ordem + N linhas ficam na MESMA transação porque todo
    // caminho público entra por `RlsPrismaWorkOrderRepository`, que envolve a chamada inteira em
    // `withTenantRls` (uma transação interativa) — o mesmo mecanismo que já dá o contexto de RLS.
    const mirror = input.checklists ? mirrorColumnsFromInputs(input.checklists) : undefined;
    const workOrder = await this.client.workOrder.create({
      data: {
        tenant_id: input.tenantId,
        code: input.code,
        title: input.title,
        description: input.description ?? null,
        customer_name: input.customerName ?? null,
        customer_document: input.customerDocument ?? null,
        customer_phone: input.customerPhone ?? null,
        request_source: input.requestSource ?? null,
        request_source_description: input.requestSourceDescription ?? null,
        requester_phone: input.requesterPhone ?? null,
        service_address: input.serviceAddress ?? null,
        service_city: input.serviceCity ?? null,
        service_state: input.serviceState ?? null,
        service_zip_code: input.serviceZipCode ?? null,
        service_latitude: input.serviceLatitude ?? null,
        service_longitude: input.serviceLongitude ?? null,
        // Ω3F-2a — destino + campos dinâmicos por tipo (aditivos/nullable).
        destination_address: input.destinationAddress ?? null,
        destination_city: input.destinationCity ?? null,
        destination_state: input.destinationState ?? null,
        destination_zip_code: input.destinationZipCode ?? null,
        destination_latitude: input.destinationLatitude ?? null,
        destination_longitude: input.destinationLongitude ?? null,
        service_details: input.serviceDetails === undefined ? Prisma.DbNull : (input.serviceDetails as Prisma.InputJsonObject),
        occurrence_type: input.occurrenceType ?? null,
        removal_tow_type: input.removalTowType ?? null,
        removal_requested_at: input.removalRequestedAt ?? null,
        authority_unit_id: input.authorityUnitId ?? null,
        yard_id: input.yardId,
        priority: input.priority,
        status: input.status ?? "open",
        assigned_operator_id: input.assignedOperatorId ?? null,
        assigned_user_id: input.assignedUserId ?? null,
        checklist_id: (mirror ? mirror.checklistId : input.checklistId) ?? null,
        // Sem junção, `checklist_snapshot` continua NÃO sendo escrito no create — comportamento de hoje,
        // preservado de propósito (o snapshot nasce no freeze do despacho). Com junção, o espelho da primária
        // vale desde o primeiro instante, senão a cópia de uma ordem já despachada nasceria sem o formulário
        // congelado que ela acabou de herdar.
        ...(mirror
          ? {
              checklist_snapshot:
                mirror.checklistSnapshot === null ? Prisma.DbNull : (mirror.checklistSnapshot as Prisma.InputJsonValue),
            }
          : {}),
        customer_id: input.customerId ?? null,
        vehicle_id: input.vehicleId ?? null,
        team_id: input.teamId ?? null,
        service_catalog_id: input.serviceCatalogId ?? null,
        scheduled_for: input.scheduledFor ?? null,
        // M-7 (J-MAPAS-8) — prazo de SLA (aditivo/nullable); null quando a OS nasce sem prazo.
        sla_due_at: input.slaDueAt ?? null,
        // Ω3F-6 — só o duplicate carimba client_action_id; o create normal manda null e cai FORA do
        // unique parcial. financial_cancellation_decision nasce null (a OS nova nunca é cancelada).
        client_action_id: input.clientActionId ?? null,
        financial_cancellation_decision: input.financialCancellationDecision ?? null,
        created_by: input.createdBy ?? null,
        updated_by: input.updatedBy ?? null,
      },
    });

    for (const link of input.checklists ?? []) {
      await this.insertChecklistLink(input.tenantId, workOrder.id, link, link.orderIndex);
    }

    return mapWorkOrderRecord(workOrder);
  }

  // CHECKLIST P1 PR-04c-A — a junção é lida e escrita por SQL explícito (e não por delegate gerado) por dois
  // motivos: o unique é PARCIAL (`WHERE removed_at IS NULL`) e a remoção é soft, duas coisas que o schema do
  // Prisma não expressa; e o mesmo SQL cabe dentro da transação interativa que o `withTenantRls` já abre.
  async listChecklists(
    tenantId: string,
    workOrderId: string,
    options?: { readonly includeRemoved?: boolean },
  ): Promise<readonly WorkOrderChecklistLink[]> {
    const records = options?.includeRemoved
      ? await this.client.$queryRaw<readonly ChecklistLinkRecord[]>`
          SELECT ${Prisma.raw(CHECKLIST_LINK_COLUMNS)}
            FROM work_order_checklists
           WHERE tenant_id = ${tenantId}::uuid AND work_order_id = ${workOrderId}::uuid
        `
      : await this.client.$queryRaw<readonly ChecklistLinkRecord[]>`
          SELECT ${Prisma.raw(CHECKLIST_LINK_COLUMNS)}
            FROM work_order_checklists
           WHERE tenant_id = ${tenantId}::uuid AND work_order_id = ${workOrderId}::uuid AND removed_at IS NULL
        `;

    const links = records.map(mapChecklistLinkRecord);

    return options?.includeRemoved ? sortChecklistLinks(links) : liveChecklistLinks(links);
  }

  // CHECKLIST P1 PR-04c (BLOQ 1 da verificação) — congela o formulário POR LINHA (paridade literal com o
  // repositório em memória). O `WHERE` carrega a IDENTIDADE inteira da junção — organização, ordem, modelo e
  // FASE — mais `removed_at IS NULL`: sem a fase, congelar a entrega carimbaria também a coleta do mesmo
  // modelo; sem o predicado de vida, uma linha retirada entre a leitura do despacho e este carimbo voltaria a
  // carregar formulário. Nenhuma linha casada ⇒ zero updates, sem erro (contrato da interface).
  //
  // O espelho `work_orders.checklist_snapshot` NÃO é tocado aqui: ele reproduz a PRIMÁRIA, que é congelada por
  // `freezeChecklistSnapshot` na mesma escrita da coluna. Dois caminhos disputando a mesma coluna no mesmo
  // despacho é exatamente como o espelho dessincronizaria.
  async freezeChecklistLinkSnapshots(input: FreezeChecklistLinkSnapshotsInput): Promise<void> {
    for (const entry of input.entries) {
      await this.client.$executeRaw`
        UPDATE work_order_checklists
           SET checklist_snapshot = ${entry.snapshot === null ? null : JSON.stringify(entry.snapshot)}::jsonb,
               updated_at = now()
         WHERE tenant_id = ${input.tenantId}::uuid
           AND work_order_id = ${input.workOrderId}::uuid
           AND checklist_id = ${entry.checklistId}::uuid
           AND role = ${entry.role}
           AND removed_at IS NULL
      `;
    }
  }

  async applyChecklists(
    input: ApplyWorkOrderChecklistsInput,
  ): Promise<ApplyWorkOrderChecklistsResult<WorkOrder> | undefined> {
    const current = await this.findById(input.tenantId, input.workOrderId);
    if (!current) return undefined;

    let live = [...(await this.listChecklists(input.tenantId, input.workOrderId))];

    // ALTA 6 — PROMOÇÃO PREGUIÇOSA (paridade literal com o repositório em memória). A PRIMEIRA escrita de
    // junção numa ordem que tem `checklist_id` e junção vazia materializa a linha legada ANTES, na mesma
    // transação. NÃO é o backfill proibido (que seria uma migração varrendo a tabela inteira): é POR-ORDEM e
    // DISPARADA POR ESCRITA. Sem ela, acrescentar uma vistoria numa ordem antiga apagaria a vistoria que ela
    // já tinha, junto com o vínculo de uma run possivelmente já respondida.
    let promoted: WorkOrderChecklistLink | undefined;
    if (live.length === 0 && current.checklistId) {
      const [legacy] = syntheticChecklistSet(current);
      if (legacy) {
        promoted = await this.insertChecklistLink(
          input.tenantId,
          input.workOrderId,
          { ...legacy, addedBy: input.actorUserId },
          0,
        );
        live = [promoted];
      }
    }

    // BLOQ 3 — base calculada ANTES das remoções: a linha acrescentada nunca vira primária enquanto uma linha
    // anterior viver, mesmo que a primária seja retirada na mesma chamada.
    const base = input.appendAfterExisting ? live.reduce((max, link) => Math.max(max, link.orderIndex), -1) + 1 : 0;

    const removalTargets = input.removeAll
      ? live.map((link) => ({ checklistId: link.checklistId, role: link.role, reason: input.removeAllReason }))
      : input.remove ?? [];

    const removed: WorkOrderChecklistLink[] = [];
    // O CHECK `(removed_at IS NULL) = (removed_by IS NULL)` do banco recusaria a remoção sem autor com um erro
    // cru de constraint; aqui ela vira erro de negócio antes de chegar lá.
    if (removalTargets.length > 0) assertChecklistRemovalHasActor(input.actorUserId);
    for (const target of removalTargets) {
      const records = await this.client.$queryRaw<readonly ChecklistLinkRecord[]>`
        UPDATE work_order_checklists
           SET removed_at = now(),
               removed_by = ${input.actorUserId ?? null}::uuid,
               removed_reason = ${target.reason ?? null},
               updated_at = now()
         WHERE tenant_id = ${input.tenantId}::uuid
           AND work_order_id = ${input.workOrderId}::uuid
           AND checklist_id = ${target.checklistId}::uuid
           AND role = ${target.role}
           AND removed_at IS NULL
        RETURNING ${Prisma.raw(CHECKLIST_LINK_COLUMNS)}
      `;
      const record = records[0];
      if (!record) continue;
      const link = mapChecklistLinkRecord(record);
      live = live.filter((existing) => existing.id !== link.id);
      removed.push(link);
    }

    const added: WorkOrderChecklistLink[] = [];
    for (const link of input.add ?? []) {
      added.push(await this.insertChecklistLink(input.tenantId, input.workOrderId, link, base + link.orderIndex));
    }
    live.push(...added);

    const links = liveChecklistLinks(live);
    const workOrder = await this.writeChecklistMirror(input, links);

    return { workOrder: workOrder ?? current, links, removed, added, promoted };
  }

  // O ESPELHO, sempre na mesma transação da escrita da junção — a invariante que impede o despacho de congelar
  // o formulário errado. Conjunto vivo vazio ⇒ as duas colunas ficam nulas.
  private async writeChecklistMirror(
    input: ApplyWorkOrderChecklistsInput,
    links: readonly WorkOrderChecklistLink[],
  ): Promise<WorkOrder | undefined> {
    const mirror = mirrorColumnsFromLinks(links);
    const updated = await this.client.workOrder.updateManyAndReturn({
      where: { tenant_id: input.tenantId, id: input.workOrderId },
      data: {
        checklist_id: mirror.checklistId ?? null,
        checklist_snapshot:
          mirror.checklistSnapshot === null ? Prisma.DbNull : (mirror.checklistSnapshot as Prisma.InputJsonValue),
        ...(input.actorUserId ? { updated_by: input.actorUserId } : {}),
      },
    });

    return updated[0] ? mapWorkOrderRecord(updated[0]) : undefined;
  }

  private async insertChecklistLink(
    tenantId: string,
    workOrderId: string,
    link: WorkOrderChecklistLinkInput,
    orderIndex: number,
  ): Promise<WorkOrderChecklistLink> {
    try {
      const records = await this.client.$queryRaw<readonly ChecklistLinkRecord[]>`
        INSERT INTO work_order_checklists (
          tenant_id, work_order_id, checklist_id, role, checklist_source, rule_id, order_index,
          checklist_snapshot, added_by
        ) VALUES (
          ${tenantId}::uuid,
          ${workOrderId}::uuid,
          ${link.checklistId}::uuid,
          ${link.role},
          ${link.source},
          ${link.ruleId ?? null}::uuid,
          ${orderIndex}::int,
          ${link.checklistSnapshot === undefined || link.checklistSnapshot === null ? null : JSON.stringify(link.checklistSnapshot)}::jsonb,
          ${link.addedBy ?? null}::uuid
        )
        RETURNING ${Prisma.raw(CHECKLIST_LINK_COLUMNS)}
      `;
      const record = records[0];
      if (!record) {
        throw new Error("work order checklist insert returned no row");
      }

      return mapChecklistLinkRecord(record);
    } catch (error) {
      // O unique parcial `(tenant_id, work_order_id, checklist_id, role) WHERE removed_at IS NULL` é a
      // autoridade final: traduzido para o MESMO 409 em PT-BR que o serviço já devolve no pré-check, para a
      // corrida entre dois ajustes simultâneos não vazar erro cru de driver (§2.8).
      if (isChecklistLinkUniqueViolation(error)) {
        throw workOrderChecklistDuplicateError();
      }
      throw error;
    }
  }

  // Ω3F-6 — pre-check tenant-scoped da idempotência do duplicate (o unique parcial é a rede contra corrida).
  async findByClientActionId(tenantId: string, clientActionId: string): Promise<WorkOrder | undefined> {
    const workOrder = await this.client.workOrder.findFirst({
      where: {
        tenant_id: tenantId,
        client_action_id: clientActionId,
      },
    });

    return workOrder ? mapWorkOrderRecord(workOrder) : undefined;
  }

  async list(input: ListWorkOrdersInput): Promise<ListWorkOrdersResult> {
    // B-SAN3-13 (R2-N3) — ator escopado cujo id não tem forma de UUID (o `sub` de bancada, `tecnico.demo`): nenhuma OS
    // pode casar (`assigned_operator_id` é `uuid`). Responde vazio SEM consultar — `OR: []` não é falso no Prisma 7.
    if (input.assignedToActor && assignedToActorUuidOperatorIds(input).length === 0) {
      return { items: [], total: 0, limit: input.limit, offset: input.offset, nextCursor: null };
    }
    const where = buildWhere(input);
    // B-LEG-M04-07 07e — soma e contagem do MESMO filtro da lista INTEIRA (não só da página), no servidor.
    // O where é o SEM cursor — o do conjunto, a mesma razão do `total` logo abaixo.
    const billingTotals = input.billingNotInvoicedOnly ? await this.billingTotals(input.tenantId, where) : undefined;
    // B-SAN3-13 (R2-1 + E2) — modo cursor (`paginate: "cursor"`, inclusive na 1ª página): ordem `id desc` —
    // comparação EXATA sobre a PK, sem o `created_at` (µs no banco × ms no JS) — e, havendo cursor, `id < cursor` como
    // chave simples (não colide com nada do `where`). O `count` usa o `where` SEM o cursor: `total` é o do conjunto,
    // não o do resto da caminhada. Modo offset: a ordem de sempre e `nextCursor: null`.
    const cursorMode = input.paginate === "cursor";
    const [records, total] = await Promise.all([
      cursorMode
        ? this.client.workOrder.findMany({
            where: input.cursorId ? { ...where, id: { lt: input.cursorId } } : where,
            include: withYard,
            orderBy: [{ id: "desc" }],
            take: input.limit,
          })
        : this.client.workOrder.findMany({
            where,
            include: withYard,
            orderBy: [
              { created_at: "desc" },
              { code: "desc" },
            ],
            take: input.limit,
            skip: input.offset,
          }),
      this.client.workOrder.count({ where }),
    ]);
    const items = records.map(mapWorkOrderRecord);

    return {
      items,
      total,
      limit: input.limit,
      offset: cursorMode ? 0 : input.offset,
      nextCursor: cursorMode ? nextWorkOrderCursor(items, input.limit) : null,
      ...(billingTotals ? { billingTotals } : {}),
    };
  }

  // B-LEG-M04-07 07e — `billingTotals` do recorte: contagem das OS do where + Σ dos itens FATURÁVEIS
  // (deleted_at NULL E invoiced_at NULL — a regra do faturamento, work-order-financial.repository.ts:14),
  // AGRUPADA POR MOEDA: dinheiro de moedas diferentes nunca se soma (cada OS é single-currency, 422
  // currency_mismatch em work-order-financial.service.ts). Os ids vêm do MESMO where da lista (recorte de
  // organização, pátios e filtros), e o IN é fatiado para caber nos parâmetros do driver.
  private async billingTotals(tenantId: string, where: Prisma.WorkOrderWhereInput): Promise<WorkOrderBillingTotals> {
    const rows = await this.client.workOrder.findMany({ where, select: { id: true } });
    const ids = rows.map((row) => row.id);
    const byCurrency = new Map<string, number>();
    for (let start = 0; start < ids.length; start += BILLING_TOTALS_ID_CHUNK) {
      const groups = await this.client.workOrderFinancialItem.groupBy({
        by: ["currency"],
        where: {
          tenant_id: tenantId,
          deleted_at: null,
          invoiced_at: null,
          work_order_id: { in: ids.slice(start, start + BILLING_TOTALS_ID_CHUNK) },
        },
        _sum: { total_amount: true },
      });
      for (const group of groups) {
        byCurrency.set(group.currency, (byCurrency.get(group.currency) ?? 0) + Number(group._sum.total_amount ?? 0));
      }
    }
    return {
      count: ids.length,
      byCurrency: [...byCurrency.entries()]
        .map(([currency, amount]) => ({ currency, amount: roundMoney(amount) }))
        .sort((left, right) => left.currency.localeCompare(right.currency)),
    };
  }

  async findById(tenantId: string, workOrderId: string): Promise<WorkOrder | undefined> {
    const workOrder = await this.client.workOrder.findFirst({
      where: {
        tenant_id: tenantId,
        id: workOrderId,
      },
      include: withYard,
    });

    return workOrder ? mapWorkOrderRecord(workOrder) : undefined;
  }

  async update(input: UpdateWorkOrderInput): Promise<WorkOrder | undefined> {
    const updated = await this.client.workOrder.updateManyAndReturn({
      where: {
        tenant_id: input.tenantId,
        id: input.workOrderId,
      },
      data: compactRecord({
        title: input.title,
        description: nullable(input.description),
        customer_name: nullable(input.customerName),
        customer_document: nullable(input.customerDocument),
        customer_phone: nullable(input.customerPhone),
        service_address: nullable(input.serviceAddress),
        service_city: nullable(input.serviceCity),
        service_state: nullable(input.serviceState),
        service_zip_code: nullable(input.serviceZipCode),
        service_latitude: nullable(input.serviceLatitude),
        service_longitude: nullable(input.serviceLongitude),
        // Ω3F-2a — destino + campos dinâmicos; só tocados quando presentes no corpo.
        destination_address: nullable(input.destinationAddress),
        destination_city: nullable(input.destinationCity),
        destination_state: nullable(input.destinationState),
        destination_zip_code: nullable(input.destinationZipCode),
        destination_latitude: nullable(input.destinationLatitude),
        destination_longitude: nullable(input.destinationLongitude),
        service_details: input.serviceDetails === undefined ? undefined : (input.serviceDetails as Prisma.InputJsonObject),
        priority: input.priority,
        checklist_id: nullable(input.checklistId),
        scheduled_for: nullable(input.scheduledFor),
        // M-7 (J-MAPAS-8) — prazo de SLA; só tocado quando presente no corpo (nullable → undefined é
        // descartado pelo compactRecord, espelho de scheduled_for).
        sla_due_at: nullable(input.slaDueAt),
        // Ω3F-7a — km: só os campos fornecidos por setMileage chegam aqui; undefined é descartado pelo
        // compactRecord (o merge por-campo já foi resolvido no serviço).
        mileage_start: input.mileageStart,
        mileage_end: input.mileageEnd,
        mileage_source: input.mileageSource,
        mileage_corrected_at: input.mileageCorrectedAt,
        updated_by: nullable(input.updatedBy),
      }),
    });

    return updated[0] ? mapWorkOrderRecord(updated[0]) : undefined;
  }

  async updateGeocode(input: UpdateWorkOrderGeocodeInput): Promise<WorkOrder | undefined> {
    // R10 — where tenant_id+id; RETURNING vazio (inexistente/cross-tenant) → undefined (serviço → 404).
    const updated = await this.client.workOrder.updateManyAndReturn({
      where: {
        tenant_id: input.tenantId,
        id: input.workOrderId,
      },
      data: {
        service_latitude: input.latitude,
        service_longitude: input.longitude,
        service_geocoded_at: input.geocodedAt,
        service_geocode_source: input.source,
        updated_by: input.actorUserId ?? null,
      },
    });

    return updated[0] ? mapWorkOrderRecord(updated[0]) : undefined;
  }

  // Ω3F-8b — geocode do DESTINO: espelho de updateGeocode nas colunas destination_* (já existentes,
  // SEM migration). where tenant_id+id; RETURNING vazio (inexistente/cross-tenant) → undefined (→ 404).
  async updateDestinationGeocode(input: UpdateWorkOrderGeocodeInput): Promise<WorkOrder | undefined> {
    const updated = await this.client.workOrder.updateManyAndReturn({
      where: {
        tenant_id: input.tenantId,
        id: input.workOrderId,
      },
      data: {
        destination_latitude: input.latitude,
        destination_longitude: input.longitude,
        destination_geocoded_at: input.geocodedAt,
        destination_geocode_source: input.source,
        updated_by: input.actorUserId ?? null,
      },
    });

    return updated[0] ? mapWorkOrderRecord(updated[0]) : undefined;
  }

  // Ω3-c — grava (sobrescreve) o snapshot JSON na OS. where tenant_id+id; RETURNING vazio → undefined.
  async freezeChecklistSnapshot(input: FreezeChecklistSnapshotInput): Promise<WorkOrder | undefined> {
    // CHECKLIST P1 PR-04c-A — o freeze congela a LINHA PRIMÁRIA junto com a coluna da ordem. O espelho é "a
    // coluna reproduz a primária": congelar só a coluna faria o próximo ajuste do operador recalcular o
    // espelho a partir de uma linha com snapshot nulo e APAGAR o formulário que o despacho prometeu ao campo.
    const primary = pickPrimaryChecklistLink(await this.listChecklists(input.tenantId, input.workOrderId));
    if (primary) {
      await this.client.$executeRaw`
        UPDATE work_order_checklists
           SET checklist_snapshot = ${input.checklistSnapshot === null ? null : JSON.stringify(input.checklistSnapshot)}::jsonb,
               updated_at = now()
         WHERE tenant_id = ${input.tenantId}::uuid AND id = ${primary.id}::uuid
      `;
    }

    const updated = await this.client.workOrder.updateManyAndReturn({
      where: { tenant_id: input.tenantId, id: input.workOrderId },
      data: {
        checklist_snapshot: input.checklistSnapshot === null ? Prisma.DbNull : (input.checklistSnapshot as Prisma.InputJsonValue),
        updated_by: input.actorUserId ?? null,
      },
    });

    return updated[0] ? mapWorkOrderRecord(updated[0]) : undefined;
  }

  async hasAcceptedDispatch(tenantId: string, workOrderId: string, actorUserId: string): Promise<boolean> {
    const dispatch = await this.client.fieldDispatch.findFirst({
      where: { tenant_id: tenantId, work_order_id: workOrderId, operator_user_id: actorUserId, status: "accepted",
        work_order: { assigned_user_id: actorUserId } }, select: { id: true },
    });
    return !!dispatch;
  }

  async changeStatus(input: ChangeWorkOrderStatusInput): Promise<WorkOrder | undefined> {
    // B-SAN3-26 (C26-08) — `on_site` só com um veredito emitido por `verifyCheckin`, ANTES de tocar o banco.
    assertCheckinVerdictForStatus(input);
    assertApprovalRequestOnlyOnCompletion(input);
    // P01: OS → despacho. Preserve KEY SHARE das FKs: o caminho inverso tenta NO KEY UPDATE NOWAIT.
    await this.client.$queryRaw`SELECT id FROM work_orders WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.workOrderId}::uuid FOR NO KEY UPDATE`;
    if (input.recoverDispatchAcceptance) {
      if (input.expectedStatus !== "assigned" || input.status !== "on_route" || !input.actorUserId
        || !await this.hasAcceptedDispatch(input.tenantId, input.workOrderId, input.actorUserId)) return undefined;
    }
    const now = new Date();
    // B-SAN3-23 (P-23.4) — CAS: grava só se a OS ainda estiver na situação que o serviço validou. Quem espera o
    // cancelamento re-avalia o predicado contra a linha cancelada (READ COMMITTED) e casa 0 linhas: o cancelamento
    // não é sobrescrito, e a OS cancelada não volta a aceitar item nem faturamento.
    const updated = await this.client.workOrder.updateManyAndReturn({
      where: {
        tenant_id: input.tenantId,
        id: input.workOrderId,
        status: input.expectedStatus, // B-SAN3-23:cas-status
        assigned_user_id: input.expectedAssignedUserId,
        assigned_operator_id: input.expectedAssignedOperatorId,
      },
      data: compactRecord({
        status: input.status,
        cancellation_reason: input.status === "cancelled" ? input.cancellationReason ?? input.message : undefined,
        // Ω3F-6 — undefined é DESCARTADO pelo compactRecord: o endpoint de status legado cancela sem
        // tocar a coluna (nunca forja uma decisão financeira); só o `cancel` a preenche.
        financial_cancellation_decision: input.status === "cancelled" ? input.financialCancellationDecision : undefined,
        arrived_at: input.status === "on_site" ? now : undefined,
        started_at: input.status === "in_progress" ? now : undefined,
        completed_at: isFirstCompletion(input) ? now : undefined,
        completed_by: isFirstCompletion(input) ? input.actorUserId : undefined, // FP-5a:entregador-no-status
        cancelled_at: input.status === "cancelled" ? now : undefined,
        updated_by: input.actorUserId,
      }),
    });

    if (updated[0] && input.status === "completed") {
      await deriveTowKmOnCompletion(this.client, input.tenantId, input.workOrderId);
    }

    // B-APROVACOES-DURAVEIS (item 67; plano §3.6) — o pedido de validação da conclusão nasce NA MESMA TRANSAÇÃO do status:
    // `this.client` é a transação do invólucro (`RlsPrismaWorkOrderRepository` → `withTenantRls`), e o repositório de
    // aprovações é construído com ela no próprio invólucro (a forma A de N1). Status, pedido e a linha `approval.requested` commitam juntos, ou
    // nenhum: se o pedido falha, a OS não conclui. Só depois de o CAS casar 1 linha (0 linha = nada a pedir).
    if (updated[0] && input.approvalRequest) {
      if (!this.approvals) throw new Error("The approval repository is required to complete a work order.");
      await this.approvals.request(completionApprovalRequestInput(input, input.approvalRequest)); // B-APROV:pedido-na-unidade
    }

    if (updated[0] && input.recoverDispatchAcceptance) {
      await this.createEvent(recoveredAcceptanceEvent(input.tenantId, input.workOrderId, input.actorUserId!));
    }
    // A fila do pátio só pode enxergar a entrega se o evento também foi gravado neste tx.
    if (updated[0] && input.checkinEvent) {
      await this.createEvent(input.checkinEvent);
    } else if (updated[0] && input.status === "completed") {
      await this.createEvent(completionEventInput(input));
    } else if (updated[0] && input.statusEvent) {
      await this.createEvent(input.statusEvent);
    }

    if (updated[0]) await syncDispatchStageInTx(this.client, mapWorkOrderRecord(updated[0]), input.actorUserId);

    return updated[0] ? mapWorkOrderRecord(updated[0]) : undefined;
  }

  // B-LEG-M10-03 (G-1/R4.4) — o recibo da pré-entrada pela PK tripla (tenant, usuário, ação). O serviço consulta no
  // fast-path ANTES da unidade: mesmo hash → `already_applied`; hash diferente → 409; ausente → segue para a unidade.
  async findTowIntakeReceipt(
    tenantId: string,
    actorUserId: string,
    clientActionId: string,
  ): Promise<TowIntakeReceipt | undefined> {
    const record = await this.client.towIntakeActionReceipt.findUnique({
      where: {
        tenant_id_actor_user_id_client_action_id: {
          tenant_id: tenantId,
          actor_user_id: actorUserId,
          client_action_id: clientActionId,
        },
      },
      select: { tenant_id: true, actor_user_id: true, client_action_id: true, payload_hash: true },
    });

    return record
      ? {
          tenantId: record.tenant_id,
          actorUserId: record.actor_user_id,
          clientActionId: record.client_action_id,
          payloadHash: record.payload_hash,
        }
      : undefined;
  }

  // B-LEG-M10-03 (G-1/R4.4) — a conclusão com pré-entrada como UMA unidade: uma transação interna (o `assign` faz o
  // mesmo sobre a transação do invólucro), com a trava exclusiva da OS, o recibo e a situação relidos sob ela, e então
  // status + service_details.tow_intake_v1 + completed_at + a aprovação + o evento + o recibo — tudo commita junto, ou
  // nada. O replay sob a trava devolve `already_applied`; hash diferente conflita sem escrita.
  async runTowIntakeCompletionUnit(input: RunTowIntakeCompletionUnitInput): Promise<RunTowIntakeCompletionUnitResult | undefined> {
    return this.client.$transaction(async (tx) => { // B-LEG-M10-03:atomic-unit
      // A trava exclusiva da OS, no idioma do cancelamento: quem espera relê a linha já commitada (READ COMMITTED).
      await tx.$queryRaw`SELECT id FROM work_orders WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.workOrderId}::uuid FOR NO KEY UPDATE`;
      const existing = await tx.towIntakeActionReceipt.findUnique({
        where: {
          tenant_id_actor_user_id_client_action_id: {
            tenant_id: input.tenantId,
            actor_user_id: input.actorUserId,
            client_action_id: input.clientActionId,
          },
        },
        select: { payload_hash: true },
      });
      if (existing) {
        if (existing.payload_hash !== input.payloadHash) throw towIntakePayloadMismatch();
        const replayWorkOrder = await tx.workOrder.findFirst({
          where: { tenant_id: input.tenantId, id: input.workOrderId },
        });
        if (!replayWorkOrder) return undefined;
        return {
          outcome: "already_applied",
          workOrder: mapWorkOrderRecord(replayWorkOrder),
          fromStatus: replayWorkOrder.status as WorkOrderStatus,
        };
      }
      const locked = await tx.workOrder.findFirst({
        where: { tenant_id: input.tenantId, id: input.workOrderId },
        select: { status: true, service_details: true },
      });
      if (!locked) return undefined;
      const fromStatus = locked.status as WorkOrderStatus;
      input.assertCompletable(fromStatus);
      const previousServiceDetails = (locked.service_details as Record<string, unknown> | null) ?? {};
      const unit = {
        updateWorkOrderAndComplete: async (parsed: TowIntakePayload): Promise<WorkOrder | undefined> => {
          const updated = await tx.workOrder.updateManyAndReturn({
            where: { tenant_id: input.tenantId, id: input.workOrderId },
            data: {
              status: "completed",
              // Quem esperou a trava e achou a OS já concluída por outra porta não remarca a entrega.
              ...(isFirstCompletion({ status: "completed", expectedStatus: fromStatus }) ? { completed_at: new Date(), completed_by: input.actorUserId } : {}), // FP-5a:entregador-na-unidade
              service_details: {
                ...previousServiceDetails,
                tow_intake_v1: {
                  ...parsed,
                  source: "mobile_sync",
                  client_action_id: input.clientActionId,
                },
              } as Prisma.InputJsonObject,
              updated_by: input.actorUserId,
            },
          });
          if (!updated[0]) return undefined;
          await deriveTowKmOnCompletion(tx, input.tenantId, input.workOrderId);
          return mapWorkOrderRecord(updated[0]);
        },
        createCompletionEvent: async (event: CreateWorkOrderEventInput): Promise<WorkOrderEvent> => {
          const created = await tx.workOrderEvent.create({
            data: {
              tenant_id: event.tenantId,
              work_order_id: event.workOrderId,
              event_type: event.eventType,
              from_status: event.fromStatus ?? null,
              to_status: event.toStatus ?? null,
              actor_user_id: event.actorUserId ?? null,
              message: event.message,
              metadata: toJsonObject(event.metadata ?? {}),
            },
          });
          return mapWorkOrderEventRecord(created);
        },
      };
      const parsed = input.parsed;
      const workOrder = await unit.updateWorkOrderAndComplete(parsed); // B-LEG-M10-03:complete-in-unit
      if (!workOrder) return undefined;
      await syncDispatchStageInTx(tx, workOrder, input.actorUserId);
      // A aprovação da conclusão nasce NESTA transação (a forma A de N1 aplicada ao `tx` interno): se falhar,
      // o savepoint reverte status/details/evento/recibo juntos (a prova é DB04).
      await new PrismaApprovalRepository(tx).request(
        completionApprovalRequestInput({ tenantId: input.tenantId, workOrderId: input.workOrderId }, input.approvalRequest),
      );
      const event: CreateWorkOrderEventInput = {
        tenantId: input.tenantId,
        workOrderId: input.workOrderId,
        eventType: "work_order_completed",
        fromStatus,
        toStatus: "completed",
        actorUserId: input.actorUserId,
        message: input.event.message,
        metadata: input.event.metadata,
      };
      await unit.createCompletionEvent(event); // B-LEG-M10-03:event-in-unit
      await tx.towIntakeActionReceipt.create({
        data: {
          tenant_id: input.tenantId,
          actor_user_id: input.actorUserId,
          client_action_id: input.clientActionId, // B-LEG-M10-03:durable-action
          payload_hash: input.payloadHash, // B-LEG-M10-03:payload-fingerprint
          source: "mobile_sync",
        },
      });

      return { outcome: "completed", workOrder, fromStatus };
    });
  }

  // B-SAN3-23 (P-23.1) — o cancelamento como UMA unidade, nesta ordem:
  //   (1) a trava exclusiva da linha da OS. Ela conflita com a chave estrangeira de quem insere item ou título e com a
  //       trava compartilhada da escrita de item e do faturamento: quem chegou antes commita primeiro, e a leitura
  //       seguinte já enxerga o commit dele (READ COMMITTED). É uma instrução de uma linha que não devolve nada usado
  //       depois: sem ela o código continua válido, e a falta da trava aparece no teste (C23R2-03);
  //   (2) a situação relida sob a trava, e a regra de transição do serviço sobre ela (D-1);
  //   (3) no `zero`, "há item ativo faturado?" sob a trava (R-01) e o zerar, que trava os itens em (created_at, id);
  //   (4) a situação, a decisão e o carimbo; (5) o evento (D-3).
  // Ordem total (P-23.3): a OS antes dos itens, como a escrita de item e o faturamento.
  // A TRANSAÇÃO é a do invólucro (`RlsPrismaWorkOrderRepository` → `withTenantRls`, que seta o contexto da organização
  // antes), como no `applyChecklists`: tudo commita junto, ou nada, e a falha de qualquer passo desfaz os anteriores
  // (A4). Sem `$transaction` interno de propósito: um `$transaction` sem o contexto provado na 1ª instrução entraria no
  // inventário de acessos suspeitos do B-SAN3-05 (ratchet T13).
  async cancelWithFinancialDecision(
    input: CancelWorkOrderWithFinancialDecisionInput,
  ): Promise<CancelWorkOrderWithFinancialDecisionResult | undefined> {
    const tx = this.client;
    await tx.$queryRaw`SELECT id FROM work_orders WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.workOrderId}::uuid FOR UPDATE`; // B-SAN3-23:trava-os-cancel
    const locked = await tx.workOrder.findFirst({
      where: { tenant_id: input.tenantId, id: input.workOrderId },
      select: { status: true },
    });
    if (!locked) return undefined;
    const fromStatus = locked.status as WorkOrderStatus;
    input.assertCancellable(fromStatus);
    if (input.decision === "zero") {
      if (await this.hasActiveInvoicedItem(input.tenantId, input.workOrderId)) throw hasInvoicedItemsError(); // B-SAN3-23:faturado-sob-trava
      await new PrismaWorkOrderFinancialItemRepository(tx).softDeleteAllByWorkOrder(input.tenantId, input.workOrderId, input.actorUserId);
    }
    const updated = await tx.workOrder.updateManyAndReturn({
      where: { tenant_id: input.tenantId, id: input.workOrderId },
      data: {
        status: "cancelled",
        cancellation_reason: input.cancellationReason,
        financial_cancellation_decision: input.decision,
        cancelled_at: new Date(),
        updated_by: input.actorUserId,
      },
    });
    if (!updated[0]) return undefined;
    await tx.authorityRemovalRequest.updateMany({
      where: { tenant_id: input.tenantId, work_order_id: input.workOrderId, status: { not: "CANCELLED" } },
      data: { status: "CANCELLED" },
    });
    const event: CreateWorkOrderEventInput = {
      tenantId: input.tenantId,
      workOrderId: input.workOrderId,
      eventType: "work_order_cancelled",
      fromStatus,
      toStatus: "cancelled",
      actorUserId: input.actorUserId,
      message: input.event.message,
      metadata: input.event.metadata,
    };
    await this.createEvent(event); // B-SAN3-23:evento-na-unidade

    return { workOrder: mapWorkOrderRecord(updated[0]), fromStatus };
  }

  // B-SAN3-23 (R-01) — "há item ATIVO já faturado?", na transação da unidade e sob a trava exclusiva da OS. Um
  // faturamento no protocolo da P-23 ou já commitou (e o item aparece carimbado) ou ainda espera a OS (nada faturado).
  private async hasActiveInvoicedItem(tenantId: string, workOrderId: string): Promise<boolean> {
    const found = await this.client.workOrderFinancialItem.findFirst({
      where: { tenant_id: tenantId, work_order_id: workOrderId, deleted_at: null, invoiced_at: { not: null } },
      select: { id: true },
    });
    return Boolean(found);
  }

  async assign(input: AssignWorkOrderInput): Promise<WorkOrderAssignmentWriteResult | undefined> {
    // B-O6R-07c-b1 ciclo 2 (P-ATOMICA) — OS, linha de atribuição e evento `work_order_assigned` no MESMO
    // `$transaction`: se o INSERT do evento falhar, a OS e a linha voltam junto (antes, o evento era uma segunda
    // transação, e a OS ficava atribuída sem ele).
    // B-SAN3-23 (P-23.4) — CAS sobre a situação que o serviço validou (`event.fromStatus`): a atribuição que esperou um
    // cancelamento casa 0 linhas e não grava nada (nem a linha, nem o evento).
    const result = await this.client.$transaction(async (tx) => {
      const updated = await tx.workOrder.updateManyAndReturn({
        where: {
          tenant_id: input.tenantId,
          id: input.workOrderId,
          status: input.event.fromStatus, // B-SAN3-23:cas-assign
        },
        data: {
          assigned_operator_id: input.operatorId,
          assigned_user_id: input.userId ?? null,
          // D1 — set the viatura/equipe FKs only when provided; otherwise untouched.
          ...(input.vehicleId !== undefined ? { vehicle_id: input.vehicleId } : {}),
          ...(input.teamId !== undefined ? { team_id: input.teamId } : {}),
          status: "assigned",
          updated_by: input.assignedBy ?? null,
        },
      });
      if (!updated[0]) return undefined;
      const assignment = await tx.workOrderAssignment.create({
        data: {
          tenant_id: input.tenantId,
          work_order_id: input.workOrderId,
          operator_id: input.operatorId,
          user_id: input.userId ?? null,
          assigned_by: input.assignedBy ?? null,
          metadata: {},
        },
      });
      const workOrder = mapWorkOrderRecord(updated[0]);
      const event = await tx.workOrderEvent.create({
        data: assignedEventData(input.tenantId, input.workOrderId, workOrder.status, assignment.id, input.event),
      });

      return {
        workOrder,
        assignment: mapWorkOrderAssignmentRecord(assignment),
        event: mapWorkOrderEventRecord(event),
      };
    });

    return result;
  }

  async assignFromDispatch(input: AssignWorkOrderFromDispatchInput): Promise<WorkOrderAssignmentWriteResult | undefined> {
    // B-O6R-07c-b1 ciclo 2 (P-ATOMICA) — mesma regra do `assign`: o evento entra na transação da OS e da linha.
    const result = await this.client.$transaction(async (tx) => {
      const current = await tx.workOrder.findFirst({
        where: {
          tenant_id: input.tenantId,
          id: input.workOrderId,
        },
        select: {
          status: true, assigned_user_id: true, assigned_operator_id: true,
        },
      });
      if (!current) return undefined;
      // B-SAN3-23 (P-23.4, C23R2-01) — o CAS e a situação de destino saem da situação que o SERVIÇO validou
      // (`event.fromStatus`), nunca desta leitura sem trava: se um cancelamento commitou entre a checagem do serviço e
      // aqui, esta leitura já diz `cancelled`, e um CAS sobre ela casaria e daria técnico a uma OS cancelada.
      const nextStatus = input.event.fromStatus === "open" || dispatchChangesTechnician(
        { assignedUserId: current.assigned_user_id ?? undefined, assignedOperatorId: current.assigned_operator_id ?? undefined },
        { userId: input.userId, operatorProfileId: input.operatorId },
      ) ? "assigned" : input.event.fromStatus;
      const updated = await tx.workOrder.updateManyAndReturn({
        where: {
          tenant_id: input.tenantId,
          id: input.workOrderId,
          status: input.event.fromStatus, // B-SAN3-23:cas-dispatch
        },
        data: {
          assigned_operator_id: input.operatorId,
          assigned_user_id: input.userId,
          status: nextStatus,
          updated_by: input.assignedBy,
        },
      });
      if (!updated[0]) return undefined;
      const assignment = await tx.workOrderAssignment.create({
        data: {
          tenant_id: input.tenantId,
          work_order_id: input.workOrderId,
          operator_id: input.operatorId,
          user_id: input.userId,
          assigned_by: input.assignedBy,
          metadata: toJsonObject({ source: input.source, dispatchId: input.dispatchId }),
        },
      });
      const workOrder = mapWorkOrderRecord(updated[0]);
      const event = await tx.workOrderEvent.create({
        data: assignedEventData(input.tenantId, input.workOrderId, workOrder.status, assignment.id, input.event),
      });

      return {
        workOrder,
        assignment: mapWorkOrderAssignmentRecord(assignment),
        event: mapWorkOrderEventRecord(event),
      };
    });

    return result;
  }

  async acceptRemovalClaimAssignment(input: {
    tenantId: string;
    workOrderId: string;
    userId: string;
    dispatchId: string;
    acceptedAt: Date;
  }): Promise<void> {
    const { tenantId, workOrderId, userId, dispatchId, acceptedAt } = input;
    const message = "Ordem de servico aceita.";
    const accepted = await this.changeStatus({
      tenantId, workOrderId, actorUserId: userId, expectedStatus: "assigned", status: "accepted", message,
    });
    if (!accepted) throw removalClaimAssignmentChanged();

    const assignment = await this.client.workOrderAssignment.updateMany({
      where: {
        tenant_id: tenantId, work_order_id: workOrderId, user_id: userId, status: "assigned",
        metadata: { path: ["dispatchId"], equals: dispatchId },
      },
      data: { status: "accepted", accepted_at: acceptedAt },
    });
    if (assignment.count !== 1) throw removalClaimAssignmentChanged();

    await this.createEvent({
      tenantId, workOrderId, actorUserId: userId, eventType: "work_order_status_changed",
      fromStatus: "assigned", toStatus: "accepted", message, metadata: { dispatchId },
    });
  }

  async hasActorBeenAssigned(
    tenantId: string,
    workOrderId: string,
    identity: { readonly userId: string; readonly operatorProfileId?: string },
  ): Promise<boolean> {
    const operatorMatches = [
      { operator_id: identity.userId },
      ...(identity.operatorProfileId ? [{ operator_id: identity.operatorProfileId }] : []),
    ];
    const found = await this.client.workOrderAssignment.findFirst({
      where: {
        tenant_id: tenantId,
        work_order_id: workOrderId,
        OR: [{ user_id: identity.userId }, ...operatorMatches],
      },
      select: { id: true },
    });

    return Boolean(found);
  }

  async createEvent(input: CreateWorkOrderEventInput): Promise<WorkOrderEvent> {
    const event = await this.client.workOrderEvent.create({
      data: {
        tenant_id: input.tenantId,
        work_order_id: input.workOrderId,
        event_type: input.eventType,
        from_status: input.fromStatus ?? null,
        to_status: input.toStatus ?? null,
        actor_user_id: input.actorUserId ?? null,
        message: input.message,
        metadata: toJsonObject(input.metadata ?? {}),
      },
    });

    return mapWorkOrderEventRecord(event);
  }

  async listTimeline(tenantId: string, workOrderId: string): Promise<readonly WorkOrderEvent[]> {
    const events = await this.client.workOrderEvent.findMany({
      where: {
        tenant_id: tenantId,
        work_order_id: workOrderId,
      },
      orderBy: [
        { created_at: "asc" },
      ],
    });

    return events.map(mapWorkOrderEventRecord);
  }

  // B-SAN3-16 (Emendas 1.3 e 1.3.1, DUP-580-CONCORRENTE) — a unidade do pedido de campo, nesta ordem:
  //   (1) a trava exclusiva da linha da OS, o idioma do cancelamento (`B-SAN3-23:trava-os-cancel`): o 2º envio da mesma
  //       ação espera aqui e, solto, enxerga o commit do 1º (READ COMMITTED). Ordem "OS antes de tudo" (P-23.3);
  //   (2) a situação relida sob a trava (E13-01): um cancelamento que commitou depois do `getForMutation` do serviço
  //       decide a regra da OS terminal; 0 linhas (OS ausente, ou de outra organização sob RLS) → `undefined` (E13-04);
  //   (3) o trabalho do serviço: a leitura da linha do tempo (o dedupe) e o INSERT do evento, no MESMO `tx`.
  // A TRANSAÇÃO é a do invólucro (`RlsPrismaWorkOrderRepository` → `withTenantRls`), como no cancelamento: sem
  // `$transaction` interno, e sem advisory (o guard do DIN-008 continua o único lar de `pg_advisory` em `src/**`).
  async runFieldRequestUnit<T>(
    tenantId: string,
    workOrderId: string,
    work: (unit: FieldRequestUnit) => Promise<T>,
  ): Promise<T | undefined> {
    const tx = this.client;
    await tx.$queryRaw`SELECT id FROM work_orders WHERE tenant_id = ${tenantId}::uuid AND id = ${workOrderId}::uuid FOR UPDATE`; // B-SAN3-16:trava-os-pedido
    const locked = await tx.workOrder.findFirst({
      where: { tenant_id: tenantId, id: workOrderId },
      select: { status: true, assigned_operator_id: true },
    });
    if (!locked) return undefined;
    // B-APROVACOES-DURAVEIS (Emenda 3, E-67-TRAVA) — a fila de Aprovações da unidade é o repositório construído com O
    // MESMO `tx` (forma A de N1, como no `changeStatus`): a aprovação do pedido do técnico não abre outra conexão, logo
    // não espera a própria trava, e commita (ou volta) junto com o evento. Sem o repositório, falha fechada — mas só
    // quando o pedido usa a fila (o "não consegui iniciar" não depende dela).
    return work({
      status: locked.status as WorkOrderStatus,
      assignedOperatorId: locked.assigned_operator_id ?? undefined,
      listTimeline: () => this.listTimeline(tenantId, workOrderId),
      createEvent: (input) => this.createEvent({ ...input, tenantId, workOrderId }),
      approvals: {
        request: (input) => {
          if (!this.approvals) throw new Error("The approval repository is required inside the field request unit.");
          return this.approvals.request(input); // B-APROV:pedido-tecnico-na-unidade
        },
      },
    });
  }
}

export class RlsPrismaWorkOrderRepository implements WorkOrderRepository {
  findActorOperatorProfileId(tenantId: string, userId: string): Promise<string | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaWorkOrderRepository(tx).findActorOperatorProfileId(tenantId, userId));
  }

  constructor(private readonly prismaClient: PrismaClient) {}

  nextCode(tenantId: string): Promise<string> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaWorkOrderRepository(tx).nextCode(tenantId));
  }

  create(input: CreateWorkOrderInput): Promise<WorkOrder> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaWorkOrderRepository(tx).create(input));
  }

  // B-REQUISITOS-DE-CRIACAO (F1) — a criação sob RLS, numa transação só. Com ela mais longa, duas criações ao mesmo tempo
  // podem calcular o mesmo número de OS: a que perde recomeça a unidade inteira, porque nada dela foi gravado.
  async runCreateUnit<T>(tenantId: string, work: (unit: WorkOrderCreateUnit) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaWorkOrderRepository(tx).runCreateUnit(tenantId, work));
      } catch (error) {
        const collided = isWorkOrderCodeCollision(error);
        if (collided && attempt < CREATE_CODE_ATTEMPTS) continue;
        throw collided || isCreateWaitExpired(error) ? workOrderCreateBusyError() : error;
      }
    }
  }

  findCreateReceipt(tenantId: string, receiptKey: string): Promise<WorkOrderCreateReceipt | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaWorkOrderRepository(tx).findCreateReceipt(tenantId, receiptKey));
  }

  list(input: ListWorkOrdersInput): Promise<ListWorkOrdersResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaWorkOrderRepository(tx).list(input));
  }

  findById(tenantId: string, workOrderId: string): Promise<WorkOrder | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaWorkOrderRepository(tx).findById(tenantId, workOrderId));
  }

  // Ω3F-6 — sob RLS como todo o resto: a chave de idempotência só é visível dentro do próprio tenant.
  findByClientActionId(tenantId: string, clientActionId: string): Promise<WorkOrder | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaWorkOrderRepository(tx).findByClientActionId(tenantId, clientActionId),
    );
  }

  update(input: UpdateWorkOrderInput): Promise<WorkOrder | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaWorkOrderRepository(tx).update(input));
  }

  listChecklists(
    tenantId: string,
    workOrderId: string,
    options?: { readonly includeRemoved?: boolean },
  ): Promise<readonly WorkOrderChecklistLink[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaWorkOrderRepository(tx).listChecklists(tenantId, workOrderId, options),
    );
  }

  // CHECKLIST P1 PR-04c-A — promoção + remoções + adições + espelho numa transação SÓ (a do `withTenantRls`).
  // Uma falha no meio não deixa a ordem apontando para uma vistoria que o conjunto não tem.
  applyChecklists(
    input: ApplyWorkOrderChecklistsInput,
  ): Promise<ApplyWorkOrderChecklistsResult<WorkOrder> | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) =>
      new PrismaWorkOrderRepository(tx).applyChecklists(input),
    );
  }

  // CHECKLIST P1 PR-04c — o freeze POR LINHA do despacho, sob RLS como todo o resto. As N linhas vão na MESMA
  // transação: um despacho não pode congelar a vistoria da coleta e deixar a da entrega sem formulário porque
  // a conexão caiu no meio — o campo receberia um conjunto pela metade.
  freezeChecklistLinkSnapshots(input: FreezeChecklistLinkSnapshotsInput): Promise<void> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) =>
      new PrismaWorkOrderRepository(tx).freezeChecklistLinkSnapshots(input),
    );
  }

  updateGeocode(input: UpdateWorkOrderGeocodeInput): Promise<WorkOrder | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaWorkOrderRepository(tx).updateGeocode(input));
  }

  updateDestinationGeocode(input: UpdateWorkOrderGeocodeInput): Promise<WorkOrder | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaWorkOrderRepository(tx).updateDestinationGeocode(input));
  }

  freezeChecklistSnapshot(input: FreezeChecklistSnapshotInput): Promise<WorkOrder | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaWorkOrderRepository(tx).freezeChecklistSnapshot(input));
  }

  changeStatus(input: ChangeWorkOrderStatusInput): Promise<WorkOrder | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaWorkOrderRepository(tx, new PrismaApprovalRepository(tx)).changeStatus(input));
  }

  hasAcceptedDispatch(tenantId: string, workOrderId: string, actorUserId: string): Promise<boolean> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaWorkOrderRepository(tx).hasAcceptedDispatch(tenantId, workOrderId, actorUserId));
  }

  // B-LEG-M10-03 (G-1/R4.4) — o recibo e a unidade da conclusão sob RLS, como todo o resto. O repositório de
  // aprovações nasce com o MESMO `tx` (forma A de N1); dentro da unidade, a aprovação migra para o `tx` interno.
  findTowIntakeReceipt(tenantId: string, actorUserId: string, clientActionId: string): Promise<TowIntakeReceipt | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaWorkOrderRepository(tx).findTowIntakeReceipt(tenantId, actorUserId, clientActionId),
    );
  }

  runTowIntakeCompletionUnit(input: RunTowIntakeCompletionUnitInput): Promise<RunTowIntakeCompletionUnitResult | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) =>
      new PrismaWorkOrderRepository(tx).runTowIntakeCompletionUnit(input),
    );
  }

  // B-SAN3-23 — a unidade do cancelamento sob RLS, como todo o resto. O prazo é o padrão do `$transaction` (5 s):
  // espera acima dele sai como transitório (503) no serviço, nunca 500.
  cancelWithFinancialDecision(
    input: CancelWorkOrderWithFinancialDecisionInput,
  ): Promise<CancelWorkOrderWithFinancialDecisionResult | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) =>
      new PrismaWorkOrderRepository(tx).cancelWithFinancialDecision(input),
    );
  }

  assign(input: AssignWorkOrderInput): Promise<WorkOrderAssignmentWriteResult | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaWorkOrderRepository(tx).assign(input));
  }

  assignFromDispatch(input: AssignWorkOrderFromDispatchInput): Promise<WorkOrderAssignmentWriteResult | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) =>
      new PrismaWorkOrderRepository(tx).assignFromDispatch(input),
    );
  }

  hasActorBeenAssigned(
    tenantId: string,
    workOrderId: string,
    identity: { readonly userId: string; readonly operatorProfileId?: string },
  ): Promise<boolean> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaWorkOrderRepository(tx).hasActorBeenAssigned(tenantId, workOrderId, identity),
    );
  }

  createEvent(input: CreateWorkOrderEventInput): Promise<WorkOrderEvent> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaWorkOrderRepository(tx).createEvent(input));
  }

  listTimeline(tenantId: string, workOrderId: string): Promise<readonly WorkOrderEvent[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaWorkOrderRepository(tx).listTimeline(tenantId, workOrderId));
  }

  // B-SAN3-16 (Emenda 1.3) — a unidade do pedido de campo sob RLS, numa transação só (a do `withTenantRls`), sem
  // superusuário: a trava, a releitura, a linha do tempo e o evento commitam juntos, ou nada.
  // B-APROVACOES-DURAVEIS (Emenda 3) — e a aprovação do pedido do técnico também: o repositório de aprovações nasce
  // com o MESMO `tx` (a forma A do `changeStatus`).
  // B-REQUISITOS-DE-CRIACAO (F3) — ordem das travas: pátio novo, pessoa (`confirmCreationYard`), depois a OS. Tudo no `tx` do
  // `withTenantRls`: a troca, o evento e a auditoria voltam juntos se qualquer um falhar.
  async runYardChangeUnit<T>(input: ChangeWorkOrderYardUnitInput, work: (unit: ChangeWorkOrderYardUnit) => Promise<T>): Promise<T> {
    const { tenantId, workOrderId, actorUserId, yardId } = input;
    const issuedNotices: Notification[] = [];
    try {
      const result = await withTenantRls(this.prismaClient, tenantId, async (tx) => {
        const repository = new PrismaWorkOrderRepository(tx);
        let newYardRefusal: WorkOrderError | undefined;
        try {
          await repository.confirmCreationYard({ tenantId, actorUserId, yardId }); // OS-PATIO-F3:confirma-novo
        } catch (error) {
          if (!(error instanceof WorkOrderError) || error.reason !== "yard_not_available") throw error;
          newYardRefusal = error;
        }
        // OS-PATIO-F3:trava-chamado — mesma ordem da fila (chamado antes do recurso da OS): trava o chamado ABERTO da OS
        // antes da OS, para a troca de pátio levá-lo junto sem impasse com a fila de chamados, que também trava o chamado primeiro.
        await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM authority_removal_requests
           WHERE tenant_id = ${tenantId}::uuid AND work_order_id = ${workOrderId}::uuid
             AND status IN ('OPEN', 'RECEIVED')
             FOR UPDATE`;
        const locked = await tx.$queryRaw<Array<{ code: string; status: string; yard_id: string | null; yard_name: string | null }>>`
          SELECT w.code, w.status::text AS status, w.yard_id::text AS yard_id, y.name AS yard_name
            FROM work_orders w
            LEFT JOIN yards y ON y.tenant_id = w.tenant_id AND y.id = w.yard_id
           WHERE w.tenant_id = ${tenantId}::uuid AND w.id = ${workOrderId}::uuid
             FOR UPDATE OF w`; // OS-PATIO-F3:trava-os
        const row = locked[0];
        const reach = isWorkOrderUuid(actorUserId)
          ? await readEffectiveReachInTx(tx, { tenantId, userId: actorUserId }) // OS-PATIO-F3:alcance
          : resolveUserAccessScope([]);
        const read = async (): Promise<WorkOrder> => {
          const found = await repository.findById(tenantId, workOrderId);
          if (!found) throw workOrderNotFoundError();
          return found;
        };

        return work({
          ...(row
            ? {
                workOrder: {
                  code: row.code,
                  status: row.status as WorkOrderStatus,
                  yard: row.yard_id ? { id: row.yard_id, name: row.yard_name ?? "" } : null,
                },
              }
            : {}),
          reach,
          ...(newYardRefusal ? { newYardRefusal } : {}),
          read,
          write: async ({ fromYardId, toYardId, reason, audit }) => {
            await tx.workOrder.updateMany({
              where: { tenant_id: tenantId, id: workOrderId },
              data: { yard_id: toYardId, updated_by: actorUserId }, // OS-PATIO-F3:grava
            });
            // OS-PATIO-F3:chamado — o chamado aberto da OS vai junto (mesma organização). Encerrado não muda; sem chamado, nada.
            // No MESMO tx: se a gravação do chamado falhar, a troca inteira desfaz. Só identificadores nossos (ids) no rastro.
            const openCalls = await tx.authorityRemovalRequest.findMany({
              where: { tenant_id: tenantId, work_order_id: workOrderId, status: { in: ["OPEN", "RECEIVED"] } },
              select: { id: true, yard_id: true, credential_id: true, plate: true, address: true, location_note: true },
            });
            const removalCallYardChanges = openCalls.map(({ id, yard_id }) => ({ id, fromYardId: yard_id, toYardId }));
            const removalMetadata = removalCallYardChanges.length
              ? { removalCallIds: removalCallYardChanges.map(({ id }) => id), removalCallYardChanges }
              : {};
            const occurredAt = new Date();
            await tx.authorityRemovalRequest.updateMany({
              where: { tenant_id: tenantId, work_order_id: workOrderId, status: { in: ["OPEN", "RECEIVED"] } },
              data: { yard_id: toYardId, updated_at: occurredAt },
            });
            const notifications = new PrismaNotificationRepository(tx);
            for (const call of openCalls) {
              if (call.yard_id === toYardId) continue;
              const notices = await buildRemovalYardChangeNoticesInTx(tx, {
                tenantId, callId: call.id, credentialId: call.credential_id, plate: call.plate ?? undefined,
                address: call.address ?? call.location_note ?? undefined, yardIds: [toYardId], contentYardId: toYardId, occurredAt,
              });
              // A chave de abertura preserva o aviso de quem já o recebeu.
              issuedNotices.push(...await notifications.createManyIfAbsent(notices));
            }
            await repository.createEvent({
              tenantId,
              workOrderId,
              eventType: "work_order_yard_changed",
              actorUserId,
              message: fromYardId ? "Pátio responsável trocado." : "Pátio responsável informado.",
              metadata: { fromYardId, toYardId, ...(reason ? { reason } : {}), ...removalMetadata },
            });
            // Importado aqui: o repositório de auditoria abre o cliente do banco ao carregar, e este arquivo também carrega em memória.
            const { AuditLogRepository } = await import("../core-saas/repositories/audit-log.repository.js");
            await new EnterpriseAuditLogService(new AuditLogRepository(tx), { publishEvent: false }).record({
              ...audit,
              tenantId,
              actorId: actorUserId,
              action: "work_order.yard_changed",
              resourceType: "work_order",
              resourceId: workOrderId,
              outcome: "success",
              severity: "info",
              metadata: { fromYardId, toYardId, ...removalMetadata }, // OS-PATIO-F3:auditoria (o texto do motivo fica só no evento)
            });
            return read();
          },
        });
      });
      for (const notice of issuedNotices) recordNotificationUsage(notice);
      return result;
    } catch (error) {
      const busy = isCreateWaitExpired(error) || (error instanceof WorkOrderError && error.reason === "work_order_create_busy");
      throw busy ? yardChangeBusyError() : error;
    }
  }

  runFieldRequestUnit<T>(
    tenantId: string,
    workOrderId: string,
    work: (unit: FieldRequestUnit) => Promise<T>,
  ): Promise<T | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaWorkOrderRepository(tx, new PrismaApprovalRepository(tx)).runFieldRequestUnit(tenantId, workOrderId, work),
    );
  }
}

export async function createPrismaWorkOrderRepository(): Promise<RlsPrismaWorkOrderRepository> {
  const { prisma } = await import("../../database/prisma.js");

  return new RlsPrismaWorkOrderRepository(prisma);
}

// B-SAN3-13 (CRIT-1) — toda cláusula que precisa de `OR` (ou que colidiria com uma chave simples) vai num ELEMENTO
// PRÓPRIO de um `AND` de topo; nunca `OR` no topo. Em objeto JS a segunda chave `OR` substitui a primeira: com o
// escopo do ator e o `search` lado a lado, um apagava o outro e `?search=a` como técnico devolvia a organização
// inteira no Postgres. Pela mesma razão o `openOnly` é `status notIn` DENTRO do `AND` — como chave simples, ele
// substituiria o `?status=` do chamador. As chaves simples (tenant, status, prioridade, atribuição, datas) ficam onde
// estavam: são conjunção implícita e não colidem entre si.
function assignedToActorUuidOperatorIds(input: ListWorkOrdersInput): string[] {
  return input.assignedToActor
    ? assignedToActorOperatorIds(input.assignedToActor).filter((operatorId) => isWorkOrderUuid(operatorId))
    : [];
}

function buildWhere(input: ListWorkOrdersInput): Prisma.WorkOrderWhereInput {
  const and: Prisma.WorkOrderWhereInput[] = [];
  if (input.search) {
    and.push({
      OR: [
        { code: { contains: input.search, mode: "insensitive" } },
        { title: { contains: input.search, mode: "insensitive" } },
        { description: { contains: input.search, mode: "insensitive" } },
        { customer_name: { contains: input.search, mode: "insensitive" } },
        { customer_document: { contains: input.search, mode: "insensitive" } },
        { customer_phone: { contains: input.search, mode: "insensitive" } },
        { service_address: { contains: input.search, mode: "insensitive" } },
        { service_city: { contains: input.search, mode: "insensitive" } },
      ],
    });
  }
  if (input.dispatchSearch) {
    and.push({
      OR: [
        { code: { contains: input.dispatchSearch, mode: "insensitive" } },
        ...dispatchSearchPlates(input.dispatchSearch).map((plate) => ({ service_details: { path: ["plate"], equals: plate } })),
      ],
    });
  }
  if (input.assignedToActor) {
    // O MESMO predicado do guard (`matchesAssignedToActor`): 1 elemento (sem perfil) ou 2 — nunca `undefined`. A coluna
    // é `uuid`, então só entram ids com forma de UUID (`assignedToActorUuidOperatorIds`); o caso "nenhum" nem chega
    // aqui — `list` responde vazio antes, porque `OR: []` NÃO é falso no Prisma 7 (medido no B17-db: devolvia a
    // organização inteira).
    and.push({
      OR: assignedToActorUuidOperatorIds(input).map((operatorId) => ({ assigned_operator_id: operatorId })),
    });
  }
  if (input.openOnly) {
    and.push({ status: { notIn: [...WORK_ORDER_TERMINAL_STATUSES] } });
  }
  // B-LEG-M04-07 07e — "concluída e sem faturar": concluída E sem Título a receber VÁLIDO sobre a OS.
  // Válido = vivo (deleted_at NULL) com status ≠ 'cancelled' — cancelado não conta como faturado (mandato);
  // complementar e parcialmente pago CONTAM (existe título a receber vivo). `none` sobre a relação
  // financial_titles (schema.prisma, WorkOrder.financial_titles): o predicado roda no banco, ANTES da
  // paginação, dentro do MESMO where dos recortes de organização/pátio/atribuição. Espelho exato do
  // predicado de work-order-billing.ts (a fonte da regra), que serve o campo e o modo memória.
  if (input.billingNotInvoicedOnly) {
    and.push({ status: "completed" });
    and.push({
      financial_titles: { none: { direction: "receivable", deleted_at: null, status: { not: "cancelled" } } },
    });
  }
  if (input.yardRead) and.push(workOrderYardReadWhere(input.yardRead)); // OS-PATIO:lista
  if (input.yardPendingOnly) and.push({ yard_id: null }); // OS-PATIO-F3:sem-patio
  // Dentro do `and` porque o cursor usa a chave `id` no topo.
  if (input.workOrderIds) and.push({ id: { in: [...input.workOrderIds] } });

  return {
    tenant_id: input.tenantId,
    ...(input.status ? { status: input.status } : {}),
    ...(input.priority ? { priority: input.priority } : {}),
    ...(input.assignedOperatorId ? { assigned_operator_id: input.assignedOperatorId } : {}),
    ...(input.assignedUserId ? { assigned_user_id: input.assignedUserId } : {}),
    ...(input.customerId ? { customer_id: input.customerId } : {}),
    ...(input.from || input.to
      ? {
          created_at: {
            ...(input.from ? { gte: input.from } : {}),
            ...(input.to ? { lte: input.to } : {}),
          },
        }
      : {}),
    ...(and.length > 0 ? { AND: and } : {}),
  };
}

type YardRef = { readonly id: string; readonly name: string };

// As escritas devolvem a OS sem as relações: sem pátio próprio, não dá para dizer que ela não tem pátio, e o campo fica fora.
function mapYard(record: {
  readonly yard_id: string | null;
  readonly yard?: YardRef | null;
  readonly authority_unit?: { readonly default_yard: YardRef | null } | null;
}): Pick<WorkOrder, "yardId" | "yardName"> {
  if (record.yard === undefined) return record.yard_id ? { yardId: record.yard_id } : {};
  const yard = record.yard ?? record.authority_unit?.default_yard ?? null;
  const suggested = record.authority_unit?.default_yard;
  return {
    yardId: yard?.id ?? null,
    yardName: yard?.name ?? null,
    ...(record.yard ? {} : { yardPending: true as const, ...(suggested ? { suggestedYard: { id: suggested.id, name: suggested.name } } : {}) }),
  };
}

function mapWorkOrderRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly code: string;
  readonly title: string;
  readonly description: string | null;
  readonly customer_name: string | null;
  readonly customer_document: string | null;
  readonly customer_phone: string | null;
  readonly request_source: string | null;
  readonly request_source_description: string | null;
  readonly requester_phone: string | null;
  readonly service_address: string | null;
  readonly service_city: string | null;
  readonly service_state: string | null;
  readonly service_zip_code: string | null;
  readonly service_latitude: unknown;
  readonly service_longitude: unknown;
  readonly service_geocoded_at: Date | null;
  readonly service_geocode_source: string | null;
  readonly destination_address: string | null;
  readonly destination_city: string | null;
  readonly destination_state: string | null;
  readonly destination_zip_code: string | null;
  readonly destination_latitude: unknown;
  readonly destination_longitude: unknown;
  readonly destination_geocoded_at: Date | null;
  readonly destination_geocode_source: string | null;
  readonly service_details: Prisma.JsonValue | null;
  readonly occurrence_type: string | null;
  readonly removal_tow_type: string | null;
  readonly removal_requested_at: Date | null;
  readonly authority_unit_id: string | null;
  readonly yard_id: string | null;
  readonly yard?: YardRef | null;
  readonly authority_unit?: { readonly default_yard: YardRef | null } | null;
  readonly priority: string;
  readonly status: string;
  readonly assigned_operator_id: string | null;
  readonly assigned_user_id: string | null;
  readonly checklist_id: string | null;
  readonly checklist_snapshot: Prisma.JsonValue | null;
  readonly customer_id: string | null;
  readonly vehicle_id: string | null;
  readonly team_id: string | null;
  readonly service_catalog_id: string | null;
  readonly scheduled_for: Date | null;
  readonly sla_due_at: Date | null;
  readonly started_at: Date | null;
  readonly arrived_at: Date | null;
  readonly completed_at: Date | null;
  readonly completed_by: string | null;
  readonly cancelled_at: Date | null;
  readonly cancellation_reason: string | null;
  readonly financial_cancellation_decision: string | null;
  readonly client_action_id: string | null;
  readonly mileage_start: unknown;
  readonly mileage_end: unknown;
  readonly mileage_source: string | null;
  readonly mileage_corrected_at: Date | null;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): WorkOrder {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    code: record.code,
    title: record.title,
    description: record.description ?? undefined,
    customerName: record.customer_name ?? undefined,
    customerDocument: record.customer_document ?? undefined,
    customerPhone: record.customer_phone ?? undefined,
    requestSource: (record.request_source ?? undefined) as WorkOrderRequestSource | undefined,
    requestSourceDescription: record.request_source_description ?? undefined,
    requesterPhone: record.requester_phone ?? undefined,
    serviceAddress: record.service_address ?? undefined,
    serviceCity: record.service_city ?? undefined,
    serviceState: record.service_state ?? undefined,
    serviceZipCode: record.service_zip_code ?? undefined,
    serviceLatitude: decimalToNumber(record.service_latitude),
    serviceLongitude: decimalToNumber(record.service_longitude),
    serviceGeocodedAt: record.service_geocoded_at ?? undefined,
    serviceGeocodeSource: record.service_geocode_source ?? undefined,
    destinationAddress: record.destination_address ?? undefined,
    destinationCity: record.destination_city ?? undefined,
    destinationState: record.destination_state ?? undefined,
    destinationZipCode: record.destination_zip_code ?? undefined,
    destinationLatitude: decimalToNumber(record.destination_latitude),
    destinationLongitude: decimalToNumber(record.destination_longitude),
    destinationGeocodedAt: record.destination_geocoded_at ?? undefined,
    destinationGeocodeSource: record.destination_geocode_source ?? undefined,
    serviceDetails: (record.service_details as Record<string, unknown> | null) ?? undefined,
    occurrenceType: record.occurrence_type ?? undefined,
    removalTowType: record.removal_tow_type ?? undefined,
    removalRequestedAt: record.removal_requested_at ?? undefined,
    authorityUnitId: record.authority_unit_id ?? undefined,
    ...mapYard(record),
    priority: record.priority as WorkOrderPriority,
    status: record.status as WorkOrderStatus,
    assignedOperatorId: record.assigned_operator_id ?? undefined,
    assignedUserId: record.assigned_user_id ?? undefined,
    checklistId: record.checklist_id ?? undefined,
    checklistSnapshot: (record.checklist_snapshot as Record<string, unknown> | null) ?? null,
    customerId: record.customer_id ?? undefined,
    vehicleId: record.vehicle_id ?? undefined,
    teamId: record.team_id ?? undefined,
    serviceCatalogId: record.service_catalog_id ?? undefined,
    scheduledFor: record.scheduled_for ?? undefined,
    // M-7 (J-MAPAS-8) — prazo de SLA; undefined quando NULL (espelho de scheduledFor).
    slaDueAt: record.sla_due_at ?? undefined,
    startedAt: record.started_at ?? undefined,
    arrivedAt: record.arrived_at ?? undefined,
    completedAt: record.completed_at ?? undefined,
    completedBy: record.completed_by ?? undefined,
    cancelledAt: record.cancelled_at ?? undefined,
    cancellationReason: record.cancellation_reason ?? undefined,
    // Ω3F-6 — a coluna é TEXT livre no banco (sem enum/CHECK, como status/priority): o cast reflete o
    // contrato validado na escrita (parseFinancialCancellationDecision é o único caminho de gravação).
    financialCancellationDecision: (record.financial_cancellation_decision as WorkOrderFinancialCancellationDecision | null) ?? undefined,
    clientActionId: record.client_action_id ?? undefined,
    // Ω3F-7a — km: DECIMAL(10,1) → number (padrão decimalToNumber do repo). undefined quando NULL.
    mileageStart: decimalToNumber(record.mileage_start),
    mileageEnd: decimalToNumber(record.mileage_end),
    mileageSource: record.mileage_source ?? undefined,
    mileageCorrectedAt: record.mileage_corrected_at ?? undefined,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

// CHECKLIST P1 PR-04c-A — colunas da junção, numa constante só: o SELECT, o RETURNING do INSERT e o RETURNING
// do UPDATE devolvem exatamente a mesma forma, então o mapeador nunca recebe um registro pela metade.
const CHECKLIST_LINK_COLUMNS = [
  "id",
  "tenant_id",
  "work_order_id",
  "checklist_id",
  "role",
  "checklist_source",
  "rule_id",
  "order_index",
  "checklist_snapshot",
  "added_by",
  "removed_at",
  "removed_by",
  "removed_reason",
  "created_at",
  "updated_at",
].join(", ");

type ChecklistLinkRecord = {
  readonly id: string;
  readonly tenant_id: string;
  readonly work_order_id: string;
  readonly checklist_id: string;
  readonly role: string;
  readonly checklist_source: string;
  readonly rule_id: string | null;
  readonly order_index: number;
  readonly checklist_snapshot: unknown;
  readonly added_by: string | null;
  readonly removed_at: Date | null;
  readonly removed_by: string | null;
  readonly removed_reason: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
};

function mapChecklistLinkRecord(record: ChecklistLinkRecord): WorkOrderChecklistLink {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    workOrderId: record.work_order_id,
    checklistId: record.checklist_id,
    // `role` e `checklist_source` são TEXT com CHECK no banco (o CHECK é a autoridade, como em status/priority):
    // o cast reflete o contrato validado na escrita, que é o único caminho de gravação.
    role: record.role as WorkOrderChecklistRole,
    source: record.checklist_source as WorkOrderChecklistSource,
    ruleId: record.rule_id ?? undefined,
    orderIndex: Number(record.order_index),
    checklistSnapshot: (record.checklist_snapshot as Record<string, unknown> | null) ?? null,
    addedBy: record.added_by ?? undefined,
    removedAt: record.removed_at ?? undefined,
    removedBy: record.removed_by ?? undefined,
    removedReason: record.removed_reason ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

// O SQL cru não passa pelo tradutor P2002 do Prisma: a violação chega como erro do driver com `code` 23505
// (unique_violation). Só interessa quando o alvo é o unique da junção — qualquer outra sobe crua.
function isChecklistLinkUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const message = "message" in error && typeof error.message === "string" ? error.message : "";
  const code = "code" in error ? String((error as { readonly code?: unknown }).code) : "";

  return (
    (code === "23505" || code === "P2002" || message.includes("23505")) &&
    (message.includes("work_order_checklists") || message.includes("work_order_checklists_unique"))
  );
}

// B-O6R-07c-b1 ciclo 2 (P-ATOMICA) — a linha de `work_order_events` da atribuição, montada dentro da transação:
// `to_status` é o status que a OS acabou de receber e `metadata.assignmentId` a linha recém-criada.
function assignedEventData(
  tenantId: string,
  workOrderId: string,
  toStatus: WorkOrderStatus,
  assignmentId: string,
  input: WorkOrderAssignmentEventInput,
) {
  return {
    tenant_id: tenantId,
    work_order_id: workOrderId,
    event_type: "work_order_assigned" as const,
    from_status: input.fromStatus,
    to_status: toStatus,
    actor_user_id: input.actorUserId,
    message: input.message,
    metadata: toJsonObject({ ...input.metadata, assignmentId }),
  };
}

function mapWorkOrderEventRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly work_order_id: string;
  readonly event_type: string;
  readonly from_status: string | null;
  readonly to_status: string | null;
  readonly actor_user_id: string | null;
  readonly message: string;
  readonly metadata: unknown;
  readonly created_at: Date;
}): WorkOrderEvent {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    workOrderId: record.work_order_id,
    eventType: record.event_type as WorkOrderEventType,
    fromStatus: (record.from_status as WorkOrderStatus | null) ?? undefined,
    toStatus: (record.to_status as WorkOrderStatus | null) ?? undefined,
    actorUserId: record.actor_user_id ?? undefined,
    message: record.message,
    metadata: isRecord(record.metadata) ? record.metadata : {},
    createdAt: record.created_at,
  };
}

function mapWorkOrderAssignmentRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly work_order_id: string;
  readonly operator_id: string;
  readonly user_id: string | null;
  readonly status: string;
  readonly assigned_by: string | null;
  readonly assigned_at: Date;
  readonly accepted_at: Date | null;
  readonly rejected_at: Date | null;
  readonly completed_at: Date | null;
  readonly metadata: unknown;
}): WorkOrderAssignment {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    workOrderId: record.work_order_id,
    operatorId: record.operator_id,
    userId: record.user_id ?? undefined,
    status: record.status as WorkOrderAssignment["status"],
    assignedBy: record.assigned_by ?? undefined,
    assignedAt: record.assigned_at,
    acceptedAt: record.accepted_at ?? undefined,
    rejectedAt: record.rejected_at ?? undefined,
    completedAt: record.completed_at ?? undefined,
    metadata: isRecord(record.metadata) ? record.metadata : {},
  };
}

// Ω3F-6 — P2002 é conflito de unique; só interessa quando o alvo é a chave de idempotência
// (work_orders_idem_key / client_action_id). Qualquer outro unique (ex.: tenant_id+code) sobe cru.
function isIdempotencyConflict(error: unknown): boolean {
  if (!isPrismaError(error, "P2002")) return false;
  const target = violatedUniqueKey(error);

  return target.includes("client_action_id") || target.includes("work_orders_idem_key");
}

function isPrismaError(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === code;
}

function decimalToNumber(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  const parsed = Number(value);

  return Number.isFinite(parsed) ? parsed : undefined;
}

function nullable<T>(value: T | undefined): T | null | undefined {
  return value === undefined ? undefined : value ?? null;
}

function compactRecord<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}

function toJsonObject(input: Record<string, unknown>): Prisma.InputJsonObject {
  return input as Prisma.InputJsonObject;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
