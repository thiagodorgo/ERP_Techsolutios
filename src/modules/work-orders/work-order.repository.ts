import { randomUUID } from "node:crypto";
import { dispatchChangesTechnician, recoveredAcceptanceEvent } from "./work-order-dispatch-stage.js";

import {
  assertApprovalRequestOnlyOnCompletion,
  completionApprovalRequestInput,
  getMemoryApprovalRepository,
  type ApprovalRepository,
} from "./approval.repository.js";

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
  SystemRemovalWorkOrderInput,
  WorkOrder,
  WorkOrderAssignment,
  WorkOrderAssignmentEventInput,
  WorkOrderAssignmentWriteResult,
  WorkOrderEvent,
  WorkOrderEventType,
  WorkOrderStatus,
} from "./work-order.types.js";
import type { MemoryWorkOrderScope, WorkOrderWriteRepository } from "./work-order-scope.js";
// B-LEG-M04-07 07e — o predicado de faturamento (título a receber válido) e a Σ dos itens faturáveis,
// na fonte única do módulo (work-order-billing.ts); o Prisma espelha o MESMO predicado em buildWhere.
import { listInvoicedWorkOrderIds, sumInvoiceableItemsByCurrency } from "./work-order-billing.js";
import { WorkOrderCreateAlreadyClaimedError, type WorkOrderCreateReceipt, type WorkOrderCreateUnit } from "./work-order-create-unit.js";
import { assertCheckinVerdictForStatus } from "./work-order.checkin.js";
import type { ChangeWorkOrderYardUnit, ChangeWorkOrderYardUnitInput } from "./work-order-yard-change.js";
import { hasInvoicedItemsError, matchesAssignedToActor, towIntakePayloadMismatch, WorkOrderError } from "./work-order.types.js";
import { isFirstCompletion, WORK_ORDER_TERMINAL_STATUSES } from "./work-order.validators.js";
import {
  assertChecklistRemovalHasActor,
  checklistRoleRank,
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
} from "./work-order-checklists.types.js";

export interface WorkOrderRepository {
  findActorOperatorProfileId?(tenantId: string, userId: string): Promise<string | undefined>;
  hasAcceptedDispatch(tenantId: string, workOrderId: string, actorUserId: string): Promise<boolean>;
  /** F3 — a unidade de completar ou trocar o pátio: trava o pátio novo e a pessoa, depois a OS. */
  runYardChangeUnit<T>(input: ChangeWorkOrderYardUnitInput, work: (unit: ChangeWorkOrderYardUnit) => Promise<T>): Promise<T>;
  nextCode(tenantId: string): Promise<string>;
  create(input: CreateWorkOrderInput): Promise<WorkOrder>;
  // B-REQUISITOS-DE-CRIACAO — a criação inteira numa transação: tudo o que `work` grava fica, ou nada fica.
  runCreateUnit<T>(tenantId: string, work: (unit: WorkOrderCreateUnit) => Promise<T>): Promise<T>;
  /** O recibo durável de uma OS criada pelo app (a chave é a de `buildCreateReceiptKey`). */
  findCreateReceipt(tenantId: string, receiptKey: string): Promise<WorkOrderCreateReceipt | undefined>;
  // CHECKLIST P1 PR-04c-A — a junção `work_order_checklists`. Por padrão devolve só as linhas VIVAS
  // (`removed_at IS NULL`), já ordenadas: a primeira é a PRIMÁRIA (a que o espelho legado reproduz).
  listChecklists(
    tenantId: string,
    workOrderId: string,
    options?: { readonly includeRemoved?: boolean },
  ): Promise<readonly WorkOrderChecklistLink[]>;
  // CHECKLIST P1 PR-04c-A — ÚNICA porta de escrita da junção depois do create. Faz, numa transação só:
  // (1) a PROMOÇÃO PREGUIÇOSA da linha legada, (2) as remoções soft, (3) as adições e (4) o recálculo do
  // espelho `work_orders.checklist_id`/`checklist_snapshot`. Ter uma porta só é o que impede o espelho de
  // dessincronizar — um caminho de escrita que esquecesse o recálculo faria o despacho congelar o formulário
  // errado. `undefined` quando a ordem não existe no tenant (o serviço traduz para 404).
  applyChecklists(input: ApplyWorkOrderChecklistsInput): Promise<ApplyWorkOrderChecklistsResult<WorkOrder> | undefined>;
  // CHECKLIST P1 PR-04c (BLOQ 1 da verificação) — congela o formulário POR LINHA nas vistorias que NÃO são a
  // primária (a primária vai por `freezeChecklistSnapshot`, junto com o espelho da ordem). É a escrita que o
  // porto do conjunto (`WorkOrderChecklistSetPort.freeze`) usa no despacho. Linha que não existir mais (retirada
  // entre a leitura e o freeze) é IGNORADA em silêncio de propósito: o despacho decide sobre o conjunto que LEU,
  // e ressuscitar uma linha removida para carimbá-la inventaria estado.
  freezeChecklistLinkSnapshots(input: FreezeChecklistLinkSnapshotsInput): Promise<void>;
  list(input: ListWorkOrdersInput): Promise<ListWorkOrdersResult>;
  findById(tenantId: string, workOrderId: string): Promise<WorkOrder | undefined>;
  // Ω3F-6 (D-Ω3F-6-DUPLICATE) — pre-check da idempotência do duplicate. TENANT-SCOPED: a chave do
  // cliente só colide dentro da própria organização (o unique parcial no banco inclui tenant_id).
  // work_orders não tem delete lógico, então não há recorte por deleted_at (ao contrário dos vizinhos).
  findByClientActionId(tenantId: string, clientActionId: string): Promise<WorkOrder | undefined>;
  update(input: UpdateWorkOrderInput): Promise<WorkOrder | undefined>;
  updateGeocode(input: UpdateWorkOrderGeocodeInput): Promise<WorkOrder | undefined>;
  // Ω3F-8b — geocode do DESTINO (espelho de updateGeocode; colunas destination_* já existem, SEM migration).
  updateDestinationGeocode(input: UpdateWorkOrderGeocodeInput): Promise<WorkOrder | undefined>;
  freezeChecklistSnapshot(input: FreezeChecklistSnapshotInput): Promise<WorkOrder | undefined>;
  changeStatus(input: ChangeWorkOrderStatusInput): Promise<WorkOrder | undefined>;
  // B-LEG-M10-03 (G-1/R4.4) — o recibo durável da pré-entrada por (tenant, usuário, client_action_id). `undefined`
  // quando nunca houve. O serviço usa no fast-path ANTES da unidade: mesmo hash → `already_applied`, hash diferente → 409.
  findTowIntakeReceipt(
    tenantId: string,
    actorUserId: string,
    clientActionId: string,
  ): Promise<TowIntakeReceipt | undefined>;
  // B-LEG-M10-03 (G-1/R4.4) — a conclusão com pré-entrada como UNIDADE: trava a OS, relê o recibo e a situação, e
  // grava status + serviceDetails.tow_intake_v1 + completed_at + evento + aprovação + recibo num commit só. Replay
  // sob a trava (mesmo hash) devolve `already_applied`; hash diferente conflita sem escrita. `undefined` quando a OS
  // não existe na organização (o serviço traduz para 404).
  runTowIntakeCompletionUnit(input: RunTowIntakeCompletionUnitInput): Promise<RunTowIntakeCompletionUnitResult | undefined>;
  // B-SAN3-23 (P-23.1) — o ÚNICO caminho do cancelamento: uma unidade sob a trava exclusiva da OS. `undefined` quando a
  // OS não existe na organização (o serviço traduz para 404).
  cancelWithFinancialDecision(
    input: CancelWorkOrderWithFinancialDecisionInput,
  ): Promise<CancelWorkOrderWithFinancialDecisionResult | undefined>;
  // B-O6R-07c-b1 ciclo 2 (P-ATOMICA) — OS (`assigned_*`), linha em `work_order_assignments` e evento
  // `work_order_assigned` numa escrita só: falha em qualquer parte deixa a OS como estava.
  assign(input: AssignWorkOrderInput): Promise<WorkOrderAssignmentWriteResult | undefined>;
  assignFromDispatch(input: AssignWorkOrderFromDispatchInput): Promise<WorkOrderAssignmentWriteResult | undefined>;
  hasActorBeenAssigned(
    tenantId: string,
    workOrderId: string,
    identity: { readonly userId: string; readonly operatorProfileId?: string },
  ): Promise<boolean>;
  createEvent(input: CreateWorkOrderEventInput): Promise<WorkOrderEvent>;
  listTimeline(tenantId: string, workOrderId: string): Promise<readonly WorkOrderEvent[]>;
  // B-SAN3-16 (Emendas 1.3 e 1.3.1, DUP-580-CONCORRENTE) — a unidade do pedido de campo: a trava exclusiva da OS, a
  // situação relida sob ela, e a leitura da linha do tempo e a gravação do evento na MESMA unidade. Dois envios da
  // mesma ação serializam: o 2º espera a trava e relê. `undefined` quando a OS não existe na organização (o serviço
  // traduz para 404), e aí `work` não roda.
  runFieldRequestUnit<T>(
    tenantId: string,
    workOrderId: string,
    work: (unit: FieldRequestUnit) => Promise<T>,
  ): Promise<T | undefined>;
  reset?(): void;
}

export type FieldRequestUnit = {
  /** A situação da OS relida SOB a trava (E13-01): é ela que decide a regra da OS terminal. */
  readonly status: WorkOrderStatus;
  /** O técnico da OS relido SOB a trava: a atribuição pode ter mudado depois da conferência do serviço. */
  readonly assignedOperatorId?: string;
  listTimeline(): Promise<readonly WorkOrderEvent[]>;
  createEvent(input: Omit<CreateWorkOrderEventInput, "tenantId" | "workOrderId">): Promise<WorkOrderEvent>;
  // B-APROVACOES-DURAVEIS (Emenda 3, E-67-TRAVA) — a fila de Aprovações DENTRO da unidade: em banco, o MESMO `tx` da
  // trava, da linha do tempo e do evento (a aprovação e o evento ficam os dois, ou nenhum); em memória, o armazém que o
  // serviço de aprovações lê (sem rollback: o limite E13-03 do 16 continua valendo só ali).
  readonly approvals: Pick<ApprovalRepository, "request">;
};

export type CreateWorkOrderEventInput = {
  readonly tenantId: string;
  readonly workOrderId: string;
  readonly eventType: WorkOrderEventType;
  readonly fromStatus?: WorkOrderStatus;
  readonly toStatus?: WorkOrderStatus;
  readonly actorUserId?: string;
  readonly message: string;
  readonly metadata?: Record<string, unknown>;
};

// O CAS determina a origem do evento, inclusive na segunda tentativa após releitura.
export function completionEventInput(input: ChangeWorkOrderStatusInput): CreateWorkOrderEventInput {
  return {
    tenantId: input.tenantId,
    workOrderId: input.workOrderId,
    eventType: "work_order_completed",
    fromStatus: input.expectedStatus,
    toStatus: "completed",
    actorUserId: input.actorUserId,
    message: input.message,
    metadata: { cancellationReason: input.cancellationReason },
  };
}

export class InMemoryWorkOrderRepository implements WorkOrderRepository {
  async findActorOperatorProfileId(tenantId: string, userId: string): Promise<string | undefined> {
    const { getMemoryOperatorProfileRepositoryForTests } = await import("../operator-profiles/operator-profile.service.js");
    return (await getMemoryOperatorProfileRepositoryForTests().findByUserId(tenantId, userId))?.id;
  }

  // B-APROVACOES-DURAVEIS (plano §3.6) — o armazém de aprovações em que a conclusão grava o pedido: por padrão, o MESMO
  // que o serviço de aprovações em memória lê.
  constructor(private readonly approvals: Pick<ApprovalRepository, "request"> = getMemoryApprovalRepository()) {}

  private readonly workOrders = new Map<string, WorkOrder>();
  private readonly events = new Map<string, WorkOrderEvent>();
  private readonly assignments = new Map<string, WorkOrderAssignment>();
  // CHECKLIST P1 PR-04c-A — a junção em memória. Espelha o unique PARCIAL do Postgres
  // `(tenant_id, work_order_id, checklist_id, role) WHERE removed_at IS NULL`: um par vivo repetido estoura
  // aqui com o MESMO 409 que o banco produz, senão um bug de serviço passaria verde em memória e só apareceria
  // em produção.
  private readonly checklistLinks = new Map<string, WorkOrderChecklistLink>();
  // B-SAN3-16 (Emenda 1.3) — a fila do pedido de campo por OS (organização + OS): o último elo de cada uma.
  private readonly fieldRequestQueues = new Map<string, Promise<void>>();
  // B-LEG-M10-03 (G-1/R4.4) — o recibo durável da pré-entrada em memória, chaveado por (tenant, usuário, ação).
  private readonly towIntakeReceipts = new Map<string, TowIntakeReceipt>();
  private readonly createReceipts = new Map<string, WorkOrderCreateReceipt>();

  async nextCode(tenantId: string): Promise<string> {
    let sequence = [...this.workOrders.values()].filter((workOrder) => workOrder.tenantId === tenantId).length + 1;
    let code = formatWorkOrderCode(sequence);

    while ([...this.workOrders.values()].some((workOrder) => workOrder.tenantId === tenantId && workOrder.code === code)) {
      sequence += 1;
      code = formatWorkOrderCode(sequence);
    }

    return code;
  }

  async create(input: CreateWorkOrderInput): Promise<WorkOrder> {
    // Ω3F-6 — espelha o unique PARCIAL do Postgres: replay do mesmo client_action_id no tenant → 409.
    // Rede extra ao pre-check do serviço (aqui é o "banco" do modo memory).
    if (input.clientActionId && (await this.findByClientActionId(input.tenantId, input.clientActionId))) {
      throw duplicateWorkOrderError();
    }

    const now = new Date();
    // CHECKLIST P1 PR-04c-A — `checklists` é a JUNÇÃO, não coluna da ordem: sai do spread para não virar campo
    // fantasma no registro em memória (o Prisma o descartaria de qualquer forma).
    const { checklists, ...columns } = input;
    const workOrderId = randomUUID();
    const links = checklists
      ? checklists.map((link) => this.buildLink(input.tenantId, workOrderId, link, link.orderIndex, now))
      : [];
    assertUniqueChecklistPairs(links);
    const workOrder: WorkOrder = {
      ...columns,
      id: workOrderId,
      status: input.status ?? "open",
      // ESPELHO na origem: quando o create traz a junção, `checklist_id`/`checklist_snapshot` são DERIVADOS da
      // linha primária — nunca do corpo. Sem junção (caminho legado/sistema), os campos do input valem como
      // sempre valeram.
      ...(checklists ? mirrorColumnsFromLinks(links) : {}),
      createdAt: now,
      updatedAt: now,
    };

    this.workOrders.set(workOrder.id, workOrder);
    for (const link of links) {
      this.checklistLinks.set(link.id, link);
    }

    return workOrder;
  }

  async listChecklists(
    tenantId: string,
    workOrderId: string,
    options?: { readonly includeRemoved?: boolean },
  ): Promise<readonly WorkOrderChecklistLink[]> {
    const all = [...this.checklistLinks.values()].filter(
      (link) => link.tenantId === tenantId && link.workOrderId === workOrderId,
    );

    return options?.includeRemoved ? sortChecklistLinks(all) : liveChecklistLinks(all);
  }

  // CHECKLIST P1 PR-04c (BLOQ 1 da verificação) — congela o formulário POR LINHA. Alvo = o par `(modelo,
  // etapa)` VIVO; linha inexistente (nunca existiu, ou foi retirada entre a leitura do despacho e este
  // carimbo) é IGNORADA em silêncio, como o contrato da interface declara: o despacho decide sobre o conjunto
  // que LEU, e ressuscitar uma linha removida para carimbá-la inventaria estado que ninguém pediu.
  //
  // Não passa pelo espelho de propósito: a coluna `work_orders.checklist_snapshot` reproduz a PRIMÁRIA, e a
  // primária é congelada por `freezeChecklistSnapshot` (que grava a coluna e a linha na mesma escrita). Se
  // este método também mexesse no espelho, dois caminhos disputariam a mesma coluna no mesmo despacho.
  async freezeChecklistLinkSnapshots(input: FreezeChecklistLinkSnapshotsInput): Promise<void> {
    if (input.entries.length === 0) return;

    const now = new Date();
    const live = await this.listChecklists(input.tenantId, input.workOrderId);

    for (const entry of input.entries) {
      const match = live.find((link) => link.checklistId === entry.checklistId && link.role === entry.role);
      if (!match) continue;

      this.checklistLinks.set(match.id, { ...match, checklistSnapshot: entry.snapshot, updatedAt: now });
    }
  }

  async applyChecklists(
    input: ApplyWorkOrderChecklistsInput,
  ): Promise<ApplyWorkOrderChecklistsResult<WorkOrder> | undefined> {
    const current = await this.findById(input.tenantId, input.workOrderId);
    if (!current) return undefined;

    const now = new Date();
    let live = [...(await this.listChecklists(input.tenantId, input.workOrderId))];

    // ALTA 6 — PROMOÇÃO PREGUIÇOSA. A PRIMEIRA escrita de junção numa ordem que tem `checklist_id` e junção
    // vazia materializa a linha legada ANTES, na mesma transação (`manual`, `rule_id=NULL`, `role='generic'`,
    // `order_index=0`, snapshot copiado). Isto NÃO é o backfill que o dono proibiu — aquele é uma MIGRAÇÃO
    // varrendo a tabela inteira; esta é promoção POR-ORDEM, DISPARADA POR ESCRITA, e só acontece na ordem que
    // alguém tocou. Sem ela: ordem antiga com T, o operador acrescenta U no envio, a junção vira [U], o espelho
    // re-aponta e T DESAPARECE — inclusive com vistoria já respondida pendurada numa ordem que não a referencia
    // mais.
    let promoted: WorkOrderChecklistLink | undefined;
    if (live.length === 0 && current.checklistId) {
      const [legacy] = syntheticChecklistSet(current);
      if (legacy) {
        promoted = this.buildLink(input.tenantId, input.workOrderId, { ...legacy, addedBy: input.actorUserId }, 0, now);
        this.checklistLinks.set(promoted.id, promoted);
        live = [promoted];
      }
    }

    // BLOQ 3 — a base do `order_index` das adições é calculada ANTES das remoções: mesmo que o operador retire
    // a primária na mesma chamada, a linha nova não salta para a frente da fila que o despacho congelou.
    const base = input.appendAfterExisting ? live.reduce((max, link) => Math.max(max, link.orderIndex), -1) + 1 : 0;

    const removalTargets = input.removeAll
      ? live.map((link) => ({ checklistId: link.checklistId, role: link.role, reason: input.removeAllReason }))
      : input.remove ?? [];

    const removed: WorkOrderChecklistLink[] = [];
    if (removalTargets.length > 0) assertChecklistRemovalHasActor(input.actorUserId);
    for (const target of removalTargets) {
      const match = live.find((link) => link.checklistId === target.checklistId && link.role === target.role);
      if (!match) continue;
      const updated: WorkOrderChecklistLink = {
        ...match,
        removedAt: now,
        removedBy: input.actorUserId,
        removedReason: target.reason,
        updatedAt: now,
      };
      this.checklistLinks.set(updated.id, updated);
      live = live.filter((link) => link.id !== match.id);
      removed.push(updated);
    }

    const added: WorkOrderChecklistLink[] = [];
    for (const link of input.add ?? []) {
      if (live.some((existing) => existing.checklistId === link.checklistId && existing.role === link.role)) {
        throw workOrderChecklistDuplicateError();
      }
      const created = this.buildLink(input.tenantId, input.workOrderId, link, base + link.orderIndex, now);
      this.checklistLinks.set(created.id, created);
      live.push(created);
      added.push(created);
    }

    const links = liveChecklistLinks(live);
    const workOrder: WorkOrder = {
      ...current,
      ...mirrorColumnsFromLinks(links),
      updatedBy: input.actorUserId ?? current.updatedBy,
      updatedAt: now,
    };
    this.workOrders.set(workOrder.id, workOrder);

    return { workOrder, links, removed, added, promoted };
  }

  private buildLink(
    tenantId: string,
    workOrderId: string,
    input: WorkOrderChecklistLinkInput,
    orderIndex: number,
    now: Date,
  ): WorkOrderChecklistLink {
    return {
      id: randomUUID(),
      tenantId,
      workOrderId,
      checklistId: input.checklistId,
      role: input.role,
      source: input.source,
      ruleId: input.ruleId,
      orderIndex,
      checklistSnapshot: input.checklistSnapshot ?? null,
      addedBy: input.addedBy,
      createdAt: now,
      updatedAt: now,
    };
  }

  async findByClientActionId(tenantId: string, clientActionId: string): Promise<WorkOrder | undefined> {
    return [...this.workOrders.values()].find(
      (workOrder) => workOrder.tenantId === tenantId && workOrder.clientActionId === clientActionId,
    );
  }

  async list(input: ListWorkOrdersInput): Promise<ListWorkOrdersResult> {
    let filtered = this.sortedWorkOrders()
      .filter((workOrder) => workOrder.tenantId === input.tenantId)
      .filter((workOrder) => !input.status || workOrder.status === input.status)
      .filter((workOrder) => !input.priority || workOrder.priority === input.priority)
      .filter((workOrder) => !input.assignedOperatorId || workOrder.assignedOperatorId === input.assignedOperatorId)
      .filter((workOrder) => !input.assignedUserId || workOrder.assignedUserId === input.assignedUserId)
      .filter((workOrder) => !input.customerId || workOrder.customerId === input.customerId)
      .filter((workOrder) => !input.from || workOrder.createdAt >= input.from)
      .filter((workOrder) => !input.to || workOrder.createdAt <= input.to)
      .filter((workOrder) => matchesSearch(workOrder, input.search))
      .filter((workOrder) => matchesDispatchSearch(workOrder, input.dispatchSearch))
      // B-SAN3-13 — o escopo do ator (predicado do guard) e a E1 ("Só as abertas"): mais dois filtros em cadeia, que
      // só restringem — a mesma semântica que o `AND` por cláusula do Prisma (`buildWhere`).
      .filter((workOrder) => !input.assignedToActor || matchesAssignedToActor(workOrder, input.assignedToActor))
      .filter((workOrder) => !input.openOnly || !WORK_ORDER_TERMINAL_STATUSES.includes(workOrder.status))
      .filter((workOrder) => !input.yardPendingOnly || !workOrder.yardId);

    // B-LEG-M04-07 07e — "concluída e sem faturar": concluída E sem Título a receber VÁLIDO (o predicado
    // vive em work-order-billing.ts). Entra DEPOIS dos recortes de organização/pátio/atribuição acima e
    // ANTES da paginação: `total`, `billingTotals` e as páginas falam do MESMO conjunto.
    let billingTotals: ListWorkOrdersResult["billingTotals"];
    if (input.billingNotInvoicedOnly) {
      const completed = filtered.filter((workOrder) => workOrder.status === "completed");
      const invoiced = await listInvoicedWorkOrderIds(
        input.tenantId,
        completed.map((workOrder) => workOrder.id),
      );
      filtered = completed.filter((workOrder) => !invoiced.has(workOrder.id));
      billingTotals = {
        count: filtered.length,
        byCurrency: await sumInvoiceableItemsByCurrency(
          input.tenantId,
          filtered.map((workOrder) => workOrder.id),
        ),
      };
    }

    // B-SAN3-13 (R2-1 + E2) — modo cursor (`paginate: "cursor"`, inclusive na 1ª página): ordem `id desc` (string do
    // uuid canônico minúsculo — a mesma ordem do `uuid` do Postgres, provada no B15-db), página `id < cursor` quando
    // há cursor; o `total` não conta a cláusula do cursor. Modo offset: a ordem de sempre e `nextCursor: null`.
    if (input.paginate === "cursor") {
      const items = [...filtered]
        .sort((left, right) => (left.id < right.id ? 1 : left.id > right.id ? -1 : 0))
        .filter((workOrder) => !input.cursorId || workOrder.id < input.cursorId)
        .slice(0, input.limit);
      return {
        items,
        total: filtered.length,
        limit: input.limit,
        offset: 0,
        nextCursor: nextWorkOrderCursor(items, input.limit),
        ...(billingTotals ? { billingTotals } : {}),
      };
    }

    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
      nextCursor: null,
      ...(billingTotals ? { billingTotals } : {}),
    };
  }

  async findById(tenantId: string, workOrderId: string): Promise<WorkOrder | undefined> {
    return this.liveWorkOrder(tenantId, workOrderId);
  }

  // B-SAN3-23 (EM1-04) — a OS viva do Map, síncrona: os escritores com CAS leem, comparam e gravam no MESMO tique.
  liveWorkOrder(tenantId: string, workOrderId: string): WorkOrder | undefined {
    const workOrder = this.workOrders.get(workOrderId);
    return workOrder?.tenantId === tenantId ? workOrder : undefined;
  }

  async update(input: UpdateWorkOrderInput): Promise<WorkOrder | undefined> {
    const current = await this.findById(input.tenantId, input.workOrderId);
    if (!current) return undefined;

    const updated: WorkOrder = {
      ...current,
      ...definedFields(input),
      updatedAt: new Date(),
    };
    this.workOrders.set(updated.id, updated);

    return updated;
  }

  async updateGeocode(input: UpdateWorkOrderGeocodeInput): Promise<WorkOrder | undefined> {
    // R10 — tenant-scoped: OS inexistente ou de outro tenant retorna undefined (serviço mapeia 404).
    const current = await this.findById(input.tenantId, input.workOrderId);
    if (!current) return undefined;

    const updated: WorkOrder = {
      ...current,
      serviceLatitude: input.latitude,
      serviceLongitude: input.longitude,
      serviceGeocodedAt: input.geocodedAt,
      serviceGeocodeSource: input.source,
      updatedBy: input.actorUserId ?? current.updatedBy,
      updatedAt: new Date(),
    };
    this.workOrders.set(updated.id, updated);

    return updated;
  }

  // Ω3F-8b — grava a coordenada geocodificada do DESTINO + metadados. Espelho de updateGeocode;
  // tenant-scoped: OS inexistente/cross-tenant → undefined (serviço mapeia 404).
  async updateDestinationGeocode(input: UpdateWorkOrderGeocodeInput): Promise<WorkOrder | undefined> {
    const current = await this.findById(input.tenantId, input.workOrderId);
    if (!current) return undefined;

    const updated: WorkOrder = {
      ...current,
      destinationLatitude: input.latitude,
      destinationLongitude: input.longitude,
      destinationGeocodedAt: input.geocodedAt,
      destinationGeocodeSource: input.source,
      updatedBy: input.actorUserId ?? current.updatedBy,
      updatedAt: new Date(),
    };
    this.workOrders.set(updated.id, updated);

    return updated;
  }

  // Ω3-c — congela (idempotente/sobrescreve) o snapshot na OS. tenant-scoped (undefined → 404 no serviço).
  async freezeChecklistSnapshot(input: FreezeChecklistSnapshotInput): Promise<WorkOrder | undefined> {
    const current = await this.findById(input.tenantId, input.workOrderId);
    if (!current) return undefined;

    const now = new Date();
    // CHECKLIST P1 PR-04c-A — o freeze grava o snapshot NA LINHA PRIMÁRIA também, na mesma escrita. O espelho
    // é "a coluna da ordem reproduz a primária": se só a coluna fosse congelada, o próximo ajuste do operador
    // recalcularia o espelho a partir de uma linha com snapshot NULL e APAGARIA o formulário congelado — a
    // ordem iria a campo sem o que o despacho prometeu.
    const primary = pickPrimaryChecklistLink(await this.listChecklists(input.tenantId, input.workOrderId));
    if (primary) {
      this.checklistLinks.set(primary.id, { ...primary, checklistSnapshot: input.checklistSnapshot, updatedAt: now });
    }

    const updated: WorkOrder = {
      ...current,
      checklistSnapshot: input.checklistSnapshot,
      updatedBy: input.actorUserId ?? current.updatedBy,
      updatedAt: now,
    };
    this.workOrders.set(updated.id, updated);

    return updated;
  }

  async hasAcceptedDispatch(tenantId: string, workOrderId: string, actorUserId: string): Promise<boolean> {
    const current = this.liveWorkOrder(tenantId, workOrderId);
    if (current?.assignedUserId !== actorUserId) return false;
    const { getMemoryFieldDispatchRepositoryForTests } = await import("../field-dispatch/field-dispatch.service.js");
    const { items } = await getMemoryFieldDispatchRepositoryForTests().list({ tenantId, workOrderId, operatorUserId: actorUserId, status: "accepted", limit: 1, offset: 0 });
    return items.length === 1;
  }

  async changeStatus(input: ChangeWorkOrderStatusInput): Promise<WorkOrder | undefined> {
    if (input.recoverDispatchAcceptance && (input.expectedStatus !== "assigned" || input.status !== "on_route" || !input.actorUserId
      || !await this.hasAcceptedDispatch(input.tenantId, input.workOrderId, input.actorUserId))) return undefined;
    // B-SAN3-26 (C26-08) — paridade com o Prisma: `on_site` só com um veredito emitido por `verifyCheckin`, ANTES do
    // CAS e de qualquer escrita (Emenda 3 da junção com o B-SAN3-23, item 4).
    assertCheckinVerdictForStatus(input);
    // B-SAN3-23 (P-23.4; Emenda 1.1, EM1-04) — paridade do CAS do Prisma: compara a OS VIVA do Map, no mesmo tique
    // da gravação (nenhum `await` entre ler, comparar e gravar), nunca um retrato tirado antes de um `await`.
    const current = this.liveWorkOrder(input.tenantId, input.workOrderId);
    if (!current) return undefined;
    if (current.status !== input.expectedStatus) return undefined;
    if (input.expectedAssignedOperatorId !== undefined && current.assignedOperatorId !== input.expectedAssignedOperatorId) return undefined;
    if (input.expectedAssignedUserId !== undefined && current.assignedUserId !== input.expectedAssignedUserId) return undefined;
    // Paridade InMemory↔Prisma da invariante do cancelamento (o Prisma tem o CHECK; aqui é a assertion
    // equivalente): OS 'cancelled' EXIGE decisão financeira (o único caminho legítimo é cancel(), que sempre
    // a grava; o /status legado passou a recusar cancelled). Um caminho rogue falha idêntico nos dois lados.
    if (input.status === "cancelled" && input.financialCancellationDecision == null) {
      throw new WorkOrderError(422, "WORK_ORDER_UNPROCESSABLE", "cancel_requires_decision", "A cancelled work order requires a financial decision.");
    }
    assertApprovalRequestOnlyOnCompletion(input);
    const now = new Date();
    const updated: WorkOrder = {
      ...current,
      status: input.status,
      cancellationReason: input.status === "cancelled" ? input.cancellationReason : current.cancellationReason,
      // Ω3F-6 — só grava a decisão quando ela VEM (cancel). Paridade exata com o compactRecord do
      // Prisma: o endpoint de status legado (sem decisão) cancela SEM carimbar a coluna, em vez de
      // sobrescrevê-la com undefined.
      ...(input.status === "cancelled" && input.financialCancellationDecision !== undefined
        ? { financialCancellationDecision: input.financialCancellationDecision }
        : {}),
      updatedBy: input.actorUserId ?? current.updatedBy,
      updatedAt: now,
      arrivedAt: input.status === "on_site" ? now : current.arrivedAt,
      startedAt: input.status === "in_progress" && !current.startedAt ? now : current.startedAt,
      completedAt: isFirstCompletion(input) ? now : current.completedAt,
      completedBy: isFirstCompletion(input) ? input.actorUserId : current.completedBy,
      cancelledAt: input.status === "cancelled" ? now : current.cancelledAt,
    };
    // B-APROVACOES-DURAVEIS — o pedido da conclusão no MESMO tique do status: o corpo síncrono do `request` da memória
    // grava o pedido antes do primeiro `await`, sem intervalo entre o status e o pedido.
    let pedido: Promise<unknown> | undefined;
    if (input.approvalRequest) pedido = this.approvals.request(completionApprovalRequestInput(input, input.approvalRequest)); // B-APROV:pedido-na-unidade-memoria
    const previousEvents = new Set(this.events.keys());
    const effect = input.checkinEvent ? this.createEvent(input.checkinEvent) : pedido;
    this.workOrders.set(updated.id, updated);
    if (effect || input.status === "completed" || input.statusEvent) {
      try {
        if (effect) await effect;
        if (input.recoverDispatchAcceptance) await this.createEvent(recoveredAcceptanceEvent(input.tenantId, input.workOrderId, input.actorUserId!));
        if (input.statusEvent && input.status !== "completed") await this.createEvent(input.statusEvent);
        if (input.status === "completed" && !input.checkinEvent) await this.createEvent(completionEventInput(input));
        const { getMemoryFieldDispatchRepositoryForTests } = await import("../field-dispatch/field-dispatch.service.js");
        await getMemoryFieldDispatchRepositoryForTests().syncWorkOrderStage(updated, input.actorUserId);
      } catch (error) {
        // Tudo ou nada também na memória: se o efeito falha, a OS volta ao que era.
        this.workOrders.set(current.id, current);
        for (const id of this.events.keys()) if (!previousEvents.has(id)) this.events.delete(id);
        throw error;
      }
    }

    return updated;
  }

  // B-LEG-M10-03 (G-1/R4.4) — o recibo da pré-entrada, chaveado por (tenant, usuário, ação).
  async findTowIntakeReceipt(
    tenantId: string,
    actorUserId: string,
    clientActionId: string,
  ): Promise<TowIntakeReceipt | undefined> {
    return this.towIntakeReceipts.get(towIntakeReceiptKey(tenantId, actorUserId, clientActionId));
  }

  // B-LEG-M10-03 (G-1/R4.4) — o dublê de memória da unidade da conclusão com pré-entrada. A mesma ordem do
  // Prisma: recibo ANTES da situação (hash diferente conflita sem escrita, mesmo hash é replay), a regra de
  // transição do serviço sobre a situação viva, e então status + serviceDetails.tow_intake_v1 + completed_at + o
  // pedido de aprovação (no mesmo tique da gravação, com rollback do status se o pedido falhar) + o evento + o
  // recibo. A atomicidade de verdade é a suíte `-db`; a memória mantém a mesma ordem e o mesmo CAS de leitura.
  async runTowIntakeCompletionUnit(input: RunTowIntakeCompletionUnitInput): Promise<RunTowIntakeCompletionUnitResult | undefined> {
    const existing = await this.findTowIntakeReceipt(input.tenantId, input.actorUserId, input.clientActionId);
    if (existing) {
      if (existing.payloadHash !== input.payloadHash) throw towIntakePayloadMismatch();
      const replayWorkOrder = this.liveWorkOrder(input.tenantId, input.workOrderId);
      if (!replayWorkOrder) return undefined;
      return { outcome: "already_applied", workOrder: replayWorkOrder, fromStatus: replayWorkOrder.status };
    }
    const current = this.liveWorkOrder(input.tenantId, input.workOrderId);
    if (!current) return undefined;
    const fromStatus = current.status;
    input.assertCompletable(fromStatus);
    const now = new Date();
    const updated: WorkOrder = {
      ...current,
      status: "completed",
      ...(isFirstCompletion({ status: "completed", expectedStatus: fromStatus }) ? { completedAt: now, completedBy: input.actorUserId } : {}),
      serviceDetails: {
        ...(current.serviceDetails ?? {}),
        tow_intake_v1: {
          ...input.parsed,
          source: "mobile_sync",
          client_action_id: input.clientActionId,
        },
      },
      updatedBy: input.actorUserId ?? current.updatedBy,
      updatedAt: now,
    };
    // B-APROV:pedido-do-guincho-na-unidade — o pedido de validação da conclusão no MESMO tique do status (como no
    // changeStatus): o corpo síncrono do `request` grava o pedido antes do primeiro `await`; se falhar, a OS volta.
    let pedido: Promise<unknown> | undefined;
    if (input.approvalRequest) {
      pedido = this.approvals.request(
        completionApprovalRequestInput({ tenantId: input.tenantId, workOrderId: input.workOrderId }, input.approvalRequest),
      );
    }
    this.workOrders.set(updated.id, updated);
    if (pedido) {
      try {
        await pedido;
      } catch (error) {
        this.workOrders.set(current.id, current);
        throw error;
      }
    }
    await this.createEvent({
      tenantId: input.tenantId,
      workOrderId: input.workOrderId,
      eventType: "work_order_completed",
      fromStatus,
      toStatus: "completed",
      actorUserId: input.actorUserId,
      message: input.event.message,
      metadata: input.event.metadata,
    });
    const { getMemoryFieldDispatchRepositoryForTests } = await import("../field-dispatch/field-dispatch.service.js");
    await getMemoryFieldDispatchRepositoryForTests().syncWorkOrderStage(updated, input.actorUserId);
    this.towIntakeReceipts.set(
      towIntakeReceiptKey(input.tenantId, input.actorUserId, input.clientActionId),
      {
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        clientActionId: input.clientActionId,
        payloadHash: input.payloadHash,
      },
    );

    return { outcome: "completed", workOrder: updated, fromStatus };
  }

  // B-SAN3-23 (D-2, corrigido pela Emenda 1.1, EM1-04) — o dublê de memória da unidade. A memória não tem trava para
  // fazer "zerar + mudar a situação" de uma vez (a prova de atomicidade é a suíte `-db`), então a ordem aqui é a que a
  // mantém consistente em toda intercalação: transição sobre a situação viva → no `zero`, "há item faturado?" → a
  // situação, com o CAS sobre a OS viva e a MESMA regra do serviço (se casar 0: relê, revalida a transição e regrava UMA
  // vez; a revalidação que falha responde o erro dela, sem ter zerado nada) → só então o zerar → o evento. Antes desta
  // correção, um `assign` dentro dos `await` do zerar fazia o CAS casar 0 e o cancelamento responder 404 com os itens já
  // zerados numa OS que não foi cancelada (medido pela crítica da emenda, 20/20).
  async cancelWithFinancialDecision(
    input: CancelWorkOrderWithFinancialDecisionInput,
  ): Promise<CancelWorkOrderWithFinancialDecisionResult | undefined> {
    const current = this.liveWorkOrder(input.tenantId, input.workOrderId);
    if (!current) return undefined;
    input.assertCancellable(current.status);
    if (input.decision === "zero" && (await input.memoryFinancials.hasActiveInvoiced())) throw hasInvoicedItemsError();
    const cancelWrite = {
      tenantId: input.tenantId,
      workOrderId: input.workOrderId,
      status: "cancelled" as const,
      message: input.event.message,
      cancellationReason: input.cancellationReason,
      financialCancellationDecision: input.decision,
      actorUserId: input.actorUserId,
    };
    let fromStatus = current.status;
    let workOrder = await this.changeStatus({ ...cancelWrite, expectedStatus: fromStatus });
    if (!workOrder) {
      const reread = this.liveWorkOrder(input.tenantId, input.workOrderId);
      if (!reread) return undefined;
      input.assertCancellable(reread.status);
      fromStatus = reread.status;
      workOrder = await this.changeStatus({ ...cancelWrite, expectedStatus: fromStatus });
      if (!workOrder) return undefined;
    }
    if (input.decision === "zero") await input.memoryFinancials.zeroActive();
    await this.createEvent({
      tenantId: input.tenantId,
      workOrderId: input.workOrderId,
      eventType: "work_order_cancelled",
      fromStatus,
      toStatus: "cancelled",
      actorUserId: input.actorUserId,
      message: input.event.message,
      metadata: input.event.metadata,
    });

    return { workOrder, fromStatus };
  }

  async assign(input: AssignWorkOrderInput): Promise<WorkOrderAssignmentWriteResult | undefined> {
    const current = this.liveWorkOrder(input.tenantId, input.workOrderId);
    if (!current) return undefined;
    // B-SAN3-23 (P-23.4; EM1-04) — paridade do CAS do Prisma (`event.fromStatus` = a situação que o serviço validou),
    // sobre a OS viva, no mesmo tique da gravação.
    if (current.status !== input.event.fromStatus) return undefined;
    const now = new Date();
    const workOrder: WorkOrder = {
      ...current,
      assignedOperatorId: input.operatorId,
      assignedUserId: input.userId,
      // D1 — set the viatura/equipe FKs only when provided; otherwise keep existing.
      ...(input.vehicleId !== undefined ? { vehicleId: input.vehicleId } : {}),
      ...(input.teamId !== undefined ? { teamId: input.teamId } : {}),
      status: "assigned",
      updatedBy: input.assignedBy ?? current.updatedBy,
      updatedAt: now,
    };
    const assignment: WorkOrderAssignment = {
      id: randomUUID(),
      tenantId: input.tenantId,
      workOrderId: input.workOrderId,
      operatorId: input.operatorId,
      userId: input.userId,
      status: "assigned",
      assignedBy: input.assignedBy,
      assignedAt: now,
      metadata: {},
    };
    const event = this.buildAssignedEvent(input.tenantId, input.workOrderId, workOrder.status, assignment.id, input.event);
    this.workOrders.set(workOrder.id, workOrder);
    this.assignments.set(assignment.id, assignment);
    this.events.set(event.id, event);

    return { workOrder, assignment, event };
  }

  async assignFromDispatch(input: AssignWorkOrderFromDispatchInput): Promise<WorkOrderAssignmentWriteResult | undefined> {
    const current = this.liveWorkOrder(input.tenantId, input.workOrderId);
    if (!current) return undefined;
    // B-SAN3-23 (P-23.4, C23R2-01; EM1-04) — paridade do CAS do Prisma: compara com a situação que o serviço validou,
    // sobre a OS viva, no mesmo tique da gravação.
    if (current.status !== input.event.fromStatus) return undefined;
    const now = new Date();
    const nextStatus: WorkOrderStatus = current.status === "open" || dispatchChangesTechnician(current, { userId: input.userId, operatorProfileId: input.operatorId }) ? "assigned" : current.status;
    const workOrder: WorkOrder = {
      ...current,
      assignedOperatorId: input.operatorId,
      assignedUserId: input.userId,
      status: nextStatus,
      updatedBy: input.assignedBy,
      updatedAt: now,
    };
    const metadata: Record<string, unknown> = { source: input.source, dispatchId: input.dispatchId };
    const assignment: WorkOrderAssignment = {
      id: randomUUID(),
      tenantId: input.tenantId,
      workOrderId: input.workOrderId,
      operatorId: input.operatorId,
      userId: input.userId,
      status: "assigned",
      assignedBy: input.assignedBy,
      assignedAt: now,
      metadata,
    };
    const event = this.buildAssignedEvent(input.tenantId, input.workOrderId, workOrder.status, assignment.id, input.event);
    this.workOrders.set(workOrder.id, workOrder);
    this.assignments.set(assignment.id, assignment);
    this.events.set(event.id, event);

    return { workOrder, assignment, event };
  }

  // B-O6R-07c-b1 ciclo 2 (P-ATOMICA) — o evento da atribuição nasce DENTRO do método que grava a OS e a linha (não
  // por `createEvent`, que é a escrita avulsa): as três escritas acontecem juntas, depois de tudo montado.
  private buildAssignedEvent(
    tenantId: string,
    workOrderId: string,
    toStatus: WorkOrderStatus,
    assignmentId: string,
    input: WorkOrderAssignmentEventInput,
  ): WorkOrderEvent {
    return {
      id: randomUUID(),
      tenantId,
      workOrderId,
      eventType: "work_order_assigned",
      fromStatus: input.fromStatus,
      toStatus,
      actorUserId: input.actorUserId,
      message: input.message,
      metadata: { ...input.metadata, assignmentId },
      createdAt: new Date(),
    };
  }

  async hasActorBeenAssigned(
    tenantId: string,
    workOrderId: string,
    identity: { readonly userId: string; readonly operatorProfileId?: string },
  ): Promise<boolean> {
    for (const assignment of this.assignments.values()) {
      if (assignment.tenantId !== tenantId || assignment.workOrderId !== workOrderId) {
        continue;
      }
      if (
        assignment.userId === identity.userId ||
        assignment.operatorId === identity.userId ||
        (Boolean(identity.operatorProfileId) && assignment.operatorId === identity.operatorProfileId)
      ) {
        return true;
      }
    }
    return false;
  }

  async createEvent(input: CreateWorkOrderEventInput): Promise<WorkOrderEvent> {
    const event: WorkOrderEvent = {
      id: randomUUID(),
      tenantId: input.tenantId,
      workOrderId: input.workOrderId,
      eventType: input.eventType,
      fromStatus: input.fromStatus,
      toStatus: input.toStatus,
      actorUserId: input.actorUserId,
      message: input.message,
      metadata: input.metadata ?? {},
      createdAt: new Date(),
    };
    this.events.set(event.id, event);

    return event;
  }

  async listTimeline(tenantId: string, workOrderId: string): Promise<readonly WorkOrderEvent[]> {
    return [...this.events.values()]
      .filter((event) => event.tenantId === tenantId && event.workOrderId === workOrderId)
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime());
  }

  // B-SAN3-16 (Emenda 1.3) — a mesma serialização da trava da OS, em memória: uma fila de promessas por OS. O trabalho
  // seguinte só começa quando o anterior terminou (com sucesso ou não), e relê a linha do tempo e a situação.
  async runFieldRequestUnit<T>(
    tenantId: string,
    workOrderId: string,
    work: (unit: FieldRequestUnit) => Promise<T>,
  ): Promise<T | undefined> {
    const key = `${tenantId}\n${workOrderId}`;
    const previous = this.fieldRequestQueues.get(key) ?? Promise.resolve();
    const current = previous.then(async () => {
      const workOrder = await this.findById(tenantId, workOrderId);
      if (!workOrder) return undefined;
      return work({
        status: workOrder.status,
        assignedOperatorId: workOrder.assignedOperatorId,
        listTimeline: () => this.listTimeline(tenantId, workOrderId),
        createEvent: (input) => this.createEvent({ ...input, tenantId, workOrderId }),
        approvals: this.approvals,
      });
    });
    const settled = current.then(
      () => undefined,
      () => undefined,
    );
    this.fieldRequestQueues.set(key, settled);
    try {
      return await current;
    } finally {
      if (this.fieldRequestQueues.get(key) === settled) this.fieldRequestQueues.delete(key);
    }
  }

  reset(): void {
    this.fieldRequestQueues.clear();
    this.workOrders.clear();
    this.events.clear();
    this.assignments.clear();
    this.checklistLinks.clear();
    this.towIntakeReceipts.clear();
    this.createReceipts.clear();
  }

  // Em memória não há alcance gravado (só teste e desenvolvimento): o pátio não é confirmado, e a falha desfaz o que gravou.
  async runCreateUnit<T>(_tenantId: string, work: (unit: WorkOrderCreateUnit) => Promise<T>): Promise<T> {
    const scope = this.openStagedScope();
    const claimed: string[] = [];
    try {
      const result = await work({
        ...scope.repository,
        claimCreateReceipt: async ({ tenantId, receiptKey, actorUserId }) => {
          const key = createReceiptMapKey(tenantId, receiptKey);
          if (this.createReceipts.has(key)) throw new WorkOrderCreateAlreadyClaimedError();
          this.createReceipts.set(key, { actorUserId, resultRef: null });
          claimed.push(key);
        },
        completeCreateReceipt: async ({ tenantId, receiptKey, actorUserId, resultRef }) => {
          this.createReceipts.set(createReceiptMapKey(tenantId, receiptKey), { actorUserId, resultRef });
        },
      });
      scope.commitStaged();
      return result;
    } catch (error) {
      scope.discardStaged();
      for (const key of claimed) this.createReceipts.delete(key);
      throw error;
    }
  }

  // F3 — em memória não há trava nem alcance gravado (só teste e desenvolvimento): o serviço confere o alcance.
  async runYardChangeUnit<T>(input: ChangeWorkOrderYardUnitInput, work: (unit: ChangeWorkOrderYardUnit) => Promise<T>): Promise<T> {
    const current = this.liveWorkOrder(input.tenantId, input.workOrderId);
    return work({
      ...(current
        ? {
            workOrder: {
              code: current.code,
              status: current.status,
              yard: current.yardId ? { id: current.yardId, name: current.yardName ?? "" } : null,
            },
          }
        : {}),
      read: async () => current!,
      write: async ({ fromYardId, toYardId, reason }) => {
        const { getMemoryAuthorityRemovalRepository } = await import("../authority/authority-removal.repository.js");
        const removal = getMemoryAuthorityRemovalRepository(this).stageOpenCallYardChanges(input.tenantId, input.workOrderId, toYardId);
        const removalMetadata = removal.changes.length
          ? { removalCallIds: removal.changes.map(({ id }) => id), removalCallYardChanges: removal.changes }
          : {};
        const updated = { ...current!, yardId: toYardId, updatedAt: new Date() };
        await this.createEvent({
          tenantId: input.tenantId,
          workOrderId: input.workOrderId,
          eventType: "work_order_yard_changed",
          actorUserId: input.actorUserId,
          message: fromYardId ? "Pátio responsável trocado." : "Pátio responsável informado.",
          metadata: { fromYardId, toYardId, ...(reason ? { reason } : {}), ...removalMetadata },
        });
        removal.commit();
        this.workOrders.set(updated.id, updated);
        return updated;
      },
    });
  }

  async findCreateReceipt(tenantId: string, receiptKey: string): Promise<WorkOrderCreateReceipt | undefined> {
    return this.createReceipts.get(createReceiptMapKey(tenantId, receiptKey));
  }

  // B-O6R-09 · fatia 6 (emenda 1.1 EM1-07) — o escopo de escrita da memória para a OS criada dentro da aprovação do
  // orçamento. DELEGA aos `nextCode`, `create` e `createEvent` reais (sem duplicar a montagem dos vínculos) e anota o
  // que foi gravado; `discardStaged()` desfaz de forma síncrona. Declarado (emenda 1.1): na memória, uma leitura feita no
  // meio pode ver a OS ainda não confirmada; no Prisma, não. A memória não roda em produção (`src/config/env.ts`).
  openStagedScope(): MemoryWorkOrderScope {
    const workOrderIds = new Set<string>();
    const eventIds = new Set<string>();
    const repository: WorkOrderWriteRepository = {
      confirmCreationYard: async () => undefined,
      nextCode: (tenantId) => this.nextCode(tenantId),
      create: async (input) => {
        const workOrder = await this.create(input);
        workOrderIds.add(workOrder.id);
        return workOrder;
      },
      createEvent: async (input) => {
        const event = await this.createEvent(input);
        eventIds.add(event.id);
        return event;
      },
    };

    return {
      kind: "memory",
      repository,
      commitStaged: () => {
        workOrderIds.clear();
        eventIds.clear();
      },
      discardStaged: () => {
        for (const id of eventIds) this.events.delete(id);
        for (const [id, event] of this.events) if (workOrderIds.has(event.workOrderId)) this.events.delete(id);
        for (const [id, assignment] of this.assignments) if (workOrderIds.has(assignment.workOrderId)) this.assignments.delete(id);
        for (const [id, link] of this.checklistLinks) if (workOrderIds.has(link.workOrderId)) this.checklistLinks.delete(id);
        for (const id of workOrderIds) this.workOrders.delete(id);
        workOrderIds.clear();
        eventIds.clear();
      },
    };
  }

  private sortedWorkOrders(): WorkOrder[] {
    return [...this.workOrders.values()].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  }
}

/** B-SAN3-13 — regra ÚNICA do `nextCursor` NO MODO CURSOR (os dois repositórios): o `id` do último item se a
 * página veio cheia. No modo offset o `nextCursor` é sempre `null` (Emenda E2). */
export function nextWorkOrderCursor(items: readonly WorkOrder[], limit: number): string | null {
  return items.length === limit && items.length > 0 ? (items[items.length - 1] as WorkOrder).id : null;
}

function createReceiptMapKey(tenantId: string, receiptKey: string): string {
  return `${tenantId}\n${receiptKey}`;
}

export function formatWorkOrderCode(sequence: number): string {
  return `OS-${String(sequence).padStart(6, "0")}`;
}

// B-LEG-M10-03 (G-1/R4.4) — chave composta do recibo: a mesma ação reenviada pelo MESMO usuário é replay; por
// OUTRO usuário (ou tenant) é outra ação. Usa '\n' para não colidir com ids.
function towIntakeReceiptKey(tenantId: string, actorUserId: string, clientActionId: string): string {
  return `${tenantId}\n${actorUserId}\n${clientActionId}`;
}

/**
 * CHECKLIST P1 PR-04c-A — O ESPELHO, num lugar só. `work_orders.checklist_id` e `checklist_snapshot` passam a
 * ser PROJEÇÃO da linha primária: o app de campo, o despacho, o dossiê de custódia e as integrações antigas
 * continuam lendo as duas colunas exatamente como hoje, e elas nunca contradizem a junção.
 * Conjunto vivo vazio ⇒ as duas colunas ficam vazias (é a ordem sem vistoria de hoje, estado legítimo).
 *
 * Compartilhada pelo repositório em memória e pelo Prisma DE PROPÓSITO: derivar o espelho de dois jeitos é
 * como uma ordem congelaria vistorias diferentes conforme o modo de persistência.
 */
export function mirrorColumnsFromLinks(links: readonly WorkOrderChecklistLink[]): {
  readonly checklistId: string | undefined;
  readonly checklistSnapshot: Record<string, unknown> | null;
} {
  const primary = pickPrimaryChecklistLink(links);

  return {
    checklistId: primary?.checklistId,
    checklistSnapshot: primary?.checklistSnapshot ?? null,
  };
}

/**
 * Mesma projeção do espelho, a partir das ENTRADAS (o create ainda não tem linhas gravadas). Empate de
 * `order_index` resolve pela ordem do payload — a fila que o operador declarou.
 */
export function mirrorColumnsFromInputs(inputs: readonly WorkOrderChecklistLinkInput[]): {
  readonly checklistId: string | undefined;
  readonly checklistSnapshot: Record<string, unknown> | null;
} {
  const primary = [...inputs].sort((left, right) => checklistRoleRank(left.role) - checklistRoleRank(right.role) || left.orderIndex - right.orderIndex)[0];

  return {
    checklistId: primary?.checklistId,
    checklistSnapshot: primary?.checklistSnapshot ?? null,
  };
}

/**
 * CHECKLIST P1 PR-04c-A — a identidade viva da junção inclui a FASE. Duas linhas do MESMO modelo na MESMA fase
 * tornariam indefinida qual vistoria o técnico recebe; o mesmo modelo em fases DIFERENTES é o caso de uso
 * central (coleta × entrega) e passa. Espelha o unique parcial do banco na borda de escrita em memória.
 */
export function assertUniqueChecklistPairs(links: readonly WorkOrderChecklistLink[]): void {
  const seen = new Set<string>();
  for (const link of links) {
    const key = `${link.checklistId}:${link.role}`;
    if (seen.has(key)) throw workOrderChecklistDuplicateError();
    seen.add(key);
  }
}

// Ω5P PR-18b — título/descrição WHITE-LABEL da OS de remoção originada pela autoridade. Carregam a PLACA (para o
// operador identificar o bem), NUNCA o nome do órgão (a OS é neutra — anti-spoof; espelha a origem neutra do sweep).
export function systemRemovalWorkOrderTitle(plate: string): string {
  return `Remoção de veículo — placa ${plate}`;
}
export function systemRemovalWorkOrderDescription(plate: string): string {
  return `Solicitação de remoção registrada para o veículo de placa ${plate}. A custódia é aberta apenas quando a ordem for concluída pela operação de campo.`;
}

// B-LEG-M09-04a — service_details da OS de remoção: placa (referência do check-in) + os campos do veículo
// declarados no contrato E-204. Só tipo/marca/modelo/observação do BEM e a quantidade — nunca PII do proprietário.
export function systemRemovalServiceDetails(input: SystemRemovalWorkOrderInput): Record<string, unknown> {
  const details: Record<string, unknown> = { plate: input.plate };
  if (input.vehicleDetail) {
    const { kind, make, model, note } = input.vehicleDetail;
    if (kind !== undefined) details.vehicleKind = kind;
    if (make !== undefined) details.vehicleMake = make;
    if (model !== undefined) details.vehicleModel = model;
    if (note !== undefined) details.vehicleNote = note;
  }
  // O processo de custódia lê o modelo e a cor daqui. O proprietário NUNCA entra: o guincheiro lê esta chave. TRI:m-09b
  if (input.vehicleModel) details.vehicle = input.vehicleModel; // TRI:m-12b
  if (input.vehicleColor) details.color = input.vehicleColor; // TRI:m-12c
  if (input.vehicleQuantity !== undefined) details.quantity = input.vehicleQuantity;
  return details;
}

// Ω5P PR-18b — método SYSTEM-only (ator SISTEMA, SEM rota/controller, inalcançável por HTTP) que ORIGINA a OS de
// remoção. Espelha o openFromRemoval do sweep: shape controlado, NÃO passa pelo create REST (nenhuma validação de
// cliente/veículo/tarifa/destino). A OS nasce 'open' (SoD: a custódia só abre na CONCLUSÃO pelo operador de campo,
// NUNCA aqui — I1/I3 intactos), vinculada ao catálogo de remoção, veículo NÃO identificado (só a placa), created_by
// NULL = SISTEMA. ACEITA um `repo` já escopado à TX do chamador (tenant-RLS): a origem da OS fica ATÔMICA com o
// INSERT da AuthorityRemovalRequest (o repo tx-scoped é PrismaWorkOrderRepository(tx) em prod; InMemory em teste).
export async function originateSystemRemovalWorkOrder(
  repo: Pick<WorkOrderRepository, "nextCode" | "create" | "createEvent">,
  input: SystemRemovalWorkOrderInput,
): Promise<WorkOrder> {
  const code = await repo.nextCode(input.tenantId);
  const workOrder = await repo.create({
    tenantId: input.tenantId,
    code,
    title: systemRemovalWorkOrderTitle(input.plate),
    description: systemRemovalWorkOrderDescription(input.plate),
    priority: "medium",
    serviceCatalogId: input.serviceCatalogId,
    serviceAddress: input.serviceAddress,
    serviceCity: input.serviceCity,
    serviceState: input.serviceState,
    serviceLatitude: input.serviceLatitude,
    serviceLongitude: input.serviceLongitude,
    occurrenceType: input.occurrenceType,
    removalTowType: input.removalTowType,
    removalRequestedAt: input.removalRequestedAt,
    authorityUnitId: input.authorityUnitId ?? undefined,
    yardId: input.yardId,
    // B-SAN3-26 — a placa da solicitação é a referência do check-in do guincheiro. B-LEG-M09-04a soma os
    // campos do veículo do contrato E-204 (tipo/marca/modelo/observação/quantidade) à mesma chave JSON.
    serviceDetails: systemRemovalServiceDetails(input),
    // Ator SISTEMA: created_by/updated_by ausentes (NULL). Veículo NÃO identificado: sem vehicleId/customer.
    status: "open",
  });
  await repo.createEvent({
    tenantId: input.tenantId,
    workOrderId: workOrder.id,
    eventType: "work_order_created",
    toStatus: workOrder.status,
    message: "Ordem de serviço criada.",
    metadata: { code: workOrder.code, priority: workOrder.priority, origin: "authority_removal", ...(input.yardId ? { yardId: input.yardId } : {}) },
  });
  return workOrder;
}

// Ω3F-6 (D-Ω3F-6-DUPLICATE) — replay do duplicate (mesmo client_action_id no tenant) → 409. Emitido
// pelo pre-check do serviço E pela violação do unique parcial (P2002) traduzida no Prisma.
export function duplicateWorkOrderError(): WorkOrderError {
  return new WorkOrderError(
    409,
    "WORK_ORDER_CONFLICT",
    "duplicate_work_order",
    "A work order with this client_action_id already exists for this organization.",
  );
}

function matchesDispatchSearch(workOrder: WorkOrder, search: string | undefined): boolean {
  if (!search) return true;
  const plate = workOrder.serviceDetails?.plate;
  return workOrder.code.toLowerCase().includes(search.toLowerCase())
    || (typeof plate === "string" && dispatchSearchPlates(search).includes(plate));
}

// The attended vehicle plate may have been saved with a hyphen by an older client.
export function dispatchSearchPlates(search: string): readonly string[] {
  const plate = search.toUpperCase().replace(/[-\s]/g, "");
  return /^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(plate)
    ? [plate, `${plate.slice(0, 3)}-${plate.slice(3)}`].flatMap((candidate) => [candidate, candidate.toLowerCase()])
    : [];
}

function matchesSearch(workOrder: WorkOrder, search: string | undefined): boolean {
  if (!search) return true;
  const normalized = search.toLowerCase();

  return [
    workOrder.code,
    workOrder.title,
    workOrder.description,
    workOrder.customerName,
    workOrder.customerDocument,
    workOrder.customerPhone,
    workOrder.serviceAddress,
    workOrder.serviceCity,
  ]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(normalized));
}

function definedFields<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
