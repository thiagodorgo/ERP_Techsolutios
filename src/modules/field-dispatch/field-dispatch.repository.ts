import { randomUUID } from "node:crypto";
import { dispatchStageForWorkOrder } from "../work-orders/work-order-dispatch-stage.js";
import type { MobileStageReceiptInput, MobileStageResult } from "./mobile-stage-receipt.js";

import type {
  CreateFieldDispatchWithEventInput,
  FieldDispatch,
  FieldDispatchEvent,
  VehicleCallHistory,
  FieldDispatchEventType,
  FieldDispatchStatus,
  FieldDispatchSummary,
  ListFieldDispatchesInput,
  ListFieldDispatchesResult,
  OperatorAtFixTime,
  OperatorAtFixTimeCandidate,
  FieldDispatchEventDraft,
  FieldDispatchIdempotencyMatch,
  FieldDispatchTransitionPatch,
  FieldDispatchTransitionResult,
  FieldDispatchWriteHooks,
  FindFieldDispatchByIdempotencyKeyInput,
  TransitionFieldDispatchInput,
} from "./field-dispatch.types.js";
import { matchesAssignedToActor, WORK_ORDER_PRIORITIES } from "../work-orders/work-order.types.js";
import { FIELD_DISPATCH_GROUP_STATUSES, FIELD_DISPATCH_SYNC_RECEIPT_KEYS, FieldDispatchError, FieldDispatchIdempotencyKeyTakenError } from "./field-dispatch.types.js";

// B-O6R-09 (R-A12 ii do plano v2; R2-06 da crítica r2) — os 4 tipos de evento OBRIGATÓRIOS só nascem na transação que
// muda o estado do despacho (`createWithEvent`/`transitionWithEvent`). `createEvent` sobra para a auditoria
// `field_dispatch_checklist_run_failed`; com qualquer um dos 4 ele recusa antes de escrever (erro de programação, 500).
export const FIELD_DISPATCH_TRANSITION_EVENT_TYPES: ReadonlySet<FieldDispatchEventType> = new Set<FieldDispatchEventType>([
  "field_dispatch_created",
  "field_dispatch_status_changed",
  "field_dispatch_cancelled",
  "field_dispatch_reassigned",
  "field_dispatch_vehicle_changed",
]);

export function assertNotTransitionEventType(eventType: FieldDispatchEventType): void {
  if (!FIELD_DISPATCH_TRANSITION_EVENT_TYPES.has(eventType)) return;

  throw new FieldDispatchError(
    500,
    "FIELD_DISPATCH_EVENT_TYPE_RESERVED",
    "event_type_reserved",
    `${eventType} só é gravado junto da escrita que ele narra (createWithEvent/transitionWithEvent).`,
  );
}

// B-TRC-01 (plano do Traccar v2.1 §4.2; A2-12) — a regra FAIL-CLOSED do operador no instante do fix, sobre os
// despachos da viatura cuja janela contém o instante (aceito até ele e não encerrado nele). Elegível é o despacho com
// `operator_assigned_at ≤ accepted_at` — o técnico que está HOJE no despacho aceitou-o DEPOIS de recebê-lo. Um
// despacho na janela com `operator_assigned_at` ou `vehicle_assigned_at` nulo (linha anterior à migração), ou com a
// atribuição do operador posterior ao aceite (reatribuído sem novo aceite), torna o histórico ambíguo e manda a posição
// à quarentena, mesmo que haja outro elegível. Idem a OS cuja viatura foi (re)atribuída DEPOIS do instante
// (`vehicleAssignedAfterFix`, ciclo 3): o que ela tinha no instante é desconhecido. Zero
// operador elegível → nenhum; mais de um operador distinto → ambíguo; exatamente um → ele.
export function classifyOperatorsAtFixTime(candidates: readonly OperatorAtFixTimeCandidate[]): OperatorAtFixTime {
  if (
    candidates.some(
      (candidate) =>
        candidate.vehicleAssignedAfterFix === true ||
        candidate.vehicleAssignedAt === null ||
        !hasCurrentOperatorAcceptance(candidate),
    )
  ) {
    return { kind: "history_ambiguous" };
  }
  const operators = new Set(candidates.map((candidate) => candidate.operatorUserId));
  if (operators.size === 0) return { kind: "none" };
  if (operators.size > 1) return { kind: "ambiguous" };
  return { kind: "single", operatorUserId: [...operators][0]! };
}

export function hasCurrentOperatorAcceptance(dispatch: { readonly acceptedAt?: Date | null; readonly operatorAssignedAt?: Date | null }): boolean {
  return dispatch.acceptedAt != null && dispatch.operatorAssignedAt != null
    && dispatch.acceptedAt.getTime() >= dispatch.operatorAssignedAt.getTime();
}

export interface FieldDispatchRepository {
  vehicleHistory(tenantId: string, vehicleId: string): Promise<VehicleCallHistory>;
  vehicleOfWorkOrders(tenantId: string, ids: readonly string[]): Promise<Map<string, { vehicleId: string | null; managed: boolean }>>;
  /**
   * B-O6R-09 (P1/P4 do plano v2) — o despacho e o evento `field_dispatch_created` numa transação só. O gancho
   * `beforeCommit` roda DENTRO dela, depois das duas escritas: se lança (a OS recusou a atribuição), nada fica.
   */
  createWithEvent(
    input: CreateFieldDispatchWithEventInput,
    hooks?: FieldDispatchWriteHooks,
  ): Promise<{ readonly dispatch: FieldDispatch; readonly event: FieldDispatchEvent }>;
  list(input: ListFieldDispatchesInput): Promise<ListFieldDispatchesResult>;
  findById(tenantId: string, dispatchId: string): Promise<FieldDispatch | undefined>;
  readOwnTowTracking?(tenantId: string, dispatchId: string, operatorUserId: string):
    Promise<{ terminal: boolean; capturedAt: Date | null } | undefined>;
  /** B-O6R-09 (P3) — o despacho de uma chave de repetição e o pedido ORIGINAL dele (do evento de criação). */
  findByIdempotencyKey(input: FindFieldDispatchByIdempotencyKeyInput): Promise<FieldDispatchIdempotencyMatch | undefined>;
  /**
   * B-O6R-09 (P1/P2/P4 do plano v2) — a mudança de status ou a reatribuição e o evento que a narra numa transação só,
   * condicionada ao `status` E ao `operator_user_id` em que foi validada. Zero linhas → `conflict` (o despacho mudou) ou
   * `not_found`, sem evento. O gancho `beforeCommit` (a atribuição da OS) roda dentro dela, depois das escritas.
   */
  transitionWithEvent(input: TransitionFieldDispatchInput, hooks?: FieldDispatchWriteHooks): Promise<FieldDispatchTransitionResult>;
  findMobileStageReceipt?(input: MobileStageReceiptInput): Promise<MobileStageResult | undefined>;
  transitionMobileStage?(input: TransitionFieldDispatchInput, receipt: MobileStageReceiptInput, workOrderId: string): Promise<MobileStageResult>;
  /** Só a auditoria `field_dispatch_checklist_run_failed`; os 4 tipos obrigatórios são recusados. */
  createEvent(input: CreateFieldDispatchEventInput): Promise<FieldDispatchEvent>;
  listTimeline(tenantId: string, dispatchId: string): Promise<readonly FieldDispatchEvent[]>;
  /**
   * B-APP-ACEITE-DESPACHO — o recibo DURÁVEL de uma decisão do técnico enviada pelo app: o evento da organização cujo
   * metadado interno carrega a MESMA `client_action_id` do MESMO ator. Gravado na transação da transição
   * (`transitionWithEvent`), então existe se e somente se a decisão foi aplicada. Nunca sai em DTO público.
   */
  findSyncReceipt(tenantId: string, actorUserId: string, clientActionId: string): Promise<FieldDispatchEvent | undefined>;
  reset?(): void;
}

export type CreateFieldDispatchEventInput = {
  readonly tenantId: string;
  readonly dispatchId: string;
  readonly workOrderId: string;
  readonly eventType: FieldDispatchEventType;
  readonly fromStatus?: FieldDispatchStatus;
  readonly toStatus?: FieldDispatchStatus;
  readonly actorUserId?: string;
  readonly message: string;
  readonly metadata?: Record<string, unknown>;
};

export class InMemoryFieldDispatchRepository implements FieldDispatchRepository {
  async vehicleHistory(tenantId: string, vehicleId: string): Promise<VehicleCallHistory> {
    const related = new Set([...this.events.values()].filter(event => event.tenantId === tenantId
      && (event.metadata.towVehicleId === vehicleId || event.metadata.previousTowVehicleId === vehicleId)).map(event => event.dispatchId));
    for (const row of this.dispatches.values()) if (row.tenantId === tenantId && row.towVehicleId === vehicleId) related.add(row.id);
    const events = [...this.events.values()].filter(event => event.tenantId === tenantId && related.has(event.dispatchId));
    return { events: events.map((event, sequence) => ({ event, sequence, atKey: `${event.createdAt.toISOString()}:${String(sequence).padStart(12, "0")}` })),
      snapshots: [...this.dispatches.values()].filter(row => row.tenantId === tenantId && related.has(row.id)) };
  }
  async vehicleOfWorkOrders(tenantId: string, ids: readonly string[]): Promise<Map<string, { vehicleId: string | null; managed: boolean }>> {
    const result = new Map<string, { vehicleId: string | null; managed: boolean }>();
    const rows = [...this.dispatches.values()].filter(row => row.tenantId === tenantId && ids.includes(row.workOrderId) && row.status !== "failed" && row.status !== "cancelled")
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
    for (const row of rows) {
      const managed = !["draft", "completed"].includes(row.status);
      if (!result.has(row.workOrderId)) result.set(row.workOrderId, { vehicleId: row.towVehicleId, managed });
      else if (managed) result.get(row.workOrderId)!.managed = true;
    }
    return result;
  }
  private readonly dispatches = new Map<string, FieldDispatch>();
  private readonly events = new Map<string, FieldDispatchEvent>();
  private readonly dispatchLocks = new Map<string, Promise<void>>();
  private readonly dispatchIdByIdempotencyId = new Map<string, string>();
  private readonly pendingIdempotencyKeys = new Set<string>();
  private readonly idempotencyWaiters = new Map<string, Promise<void>>();

  // B-O6R-09 — o mesmo contrato do Prisma: o gancho roda ANTES de o despacho e o evento entrarem no mapa, e a entrada
  // é síncrona (sem `await` entre as duas). Se o gancho lança, nada foi posto.
  //
  // A chave (R2-11 da crítica r2): a unicidade `(organização, autor, chave)` e o MESMO erro que o Prisma lança. A chave é
  // RESERVADA antes do gancho — o equivalente da entrada pendente no índice único do Postgres: um 2º pedido igual espera
  // a reserva terminar, e então ou recebe o erro (a 1ª ficou) ou cria o seu (a 1ª voltou).
  async createWithEvent(
    input: CreateFieldDispatchWithEventInput,
    hooks?: FieldDispatchWriteHooks,
  ): Promise<{ readonly dispatch: FieldDispatch; readonly event: FieldDispatchEvent }> {
    const idempotencyId =
      input.idempotencyKey === undefined ? undefined : idempotencyIdOf(input.dispatch.tenantId, input.dispatch.createdBy, input.idempotencyKey);
    if (idempotencyId === undefined) return this.insertWithEvent(input, hooks);

    for (;;) {
      const pending = this.idempotencyWaiters.get(idempotencyId);
      if (!pending || !this.pendingIdempotencyKeys.has(idempotencyId)) break;
      await pending;
    }
    if (this.dispatchIdByIdempotencyId.has(idempotencyId)) throw new FieldDispatchIdempotencyKeyTakenError();
    this.pendingIdempotencyKeys.add(idempotencyId);
    const gate = { release: () => {} };
    this.idempotencyWaiters.set(
      idempotencyId,
      new Promise<void>((resolve) => {
        gate.release = resolve;
      }),
    );
    try {
      const created = await this.insertWithEvent(input, hooks);
      this.dispatchIdByIdempotencyId.set(idempotencyId, created.dispatch.id);
      return created;
    } finally {
      this.pendingIdempotencyKeys.delete(idempotencyId);
      this.idempotencyWaiters.delete(idempotencyId);
      gate.release();
    }
  }

  async findByIdempotencyKey(input: FindFieldDispatchByIdempotencyKeyInput): Promise<FieldDispatchIdempotencyMatch | undefined> {
    const dispatchId = this.dispatchIdByIdempotencyId.get(idempotencyIdOf(input.tenantId, input.createdBy, input.idempotencyKey));
    const dispatch = dispatchId ? this.dispatches.get(dispatchId) : undefined;
    if (!dispatch || dispatch.tenantId !== input.tenantId) return undefined;
    const created = [...this.events.values()].find(
      (event) => event.dispatchId === dispatch.id && event.eventType === "field_dispatch_created",
    );
    const operatorUserId = created?.metadata.operatorUserId;

    return {
      dispatch,
      original:
        created?.toStatus && typeof operatorUserId === "string"
          ? { workOrderId: created.workOrderId, operatorUserId, towVehicleId: typeof created.metadata.towVehicleId === "string" ? created.metadata.towVehicleId : undefined, status: created.toStatus }
          : undefined,
    };
  }

  private async insertWithEvent(
    input: CreateFieldDispatchWithEventInput,
    hooks?: FieldDispatchWriteHooks,
  ): Promise<{ readonly dispatch: FieldDispatch; readonly event: FieldDispatchEvent }> {
    const now = new Date();
    const dispatch: FieldDispatch = {
      ...input.dispatch,
      towVehicleId: input.dispatch.towVehicleId ?? null,
      id: randomUUID(),
      status: input.dispatch.status ?? "assigned",
      metadata: input.dispatch.metadata ?? {},
      createdAt: now,
      updatedAt: now,
      operatorAssignedAt: now,
    };
    const event = buildEvent(dispatch, input.event, now);

    if (hooks?.beforeCommit) await hooks.beforeCommit(dispatch, { dispatches: this });
    this.dispatches.set(dispatch.id, dispatch);
    this.events.set(event.id, event);

    return { dispatch, event };
  }

  async list(input: ListFieldDispatchesInput): Promise<ListFieldDispatchesResult> {
    const candidates = this.sortedDispatches()
      .filter((dispatch) => dispatch.tenantId === input.tenantId)
      .filter((dispatch) => !input.status || dispatch.status === input.status)
      .filter((dispatch) => !input.workOrderId || dispatch.workOrderId === input.workOrderId)
      .filter((dispatch) => !input.operatorUserId || dispatch.operatorUserId === input.operatorUserId);

    const needsOrders = input.workOrderAssignedOperatorIn || input.readWorkOrderFields;
    const orders = needsOrders
      ? (await import("../work-orders/work-order.service.js")).getMemoryWorkOrderRepositoryForTests()
      : undefined;
    const assignedOperators = input.workOrderAssignedOperatorIn && new Set(input.workOrderAssignedOperatorIn);
    const eligible: ListFieldDispatchesResult["items"][number][] = [];
    for (const dispatch of candidates) {
      const order = orders ? await orders.findById(input.tenantId, dispatch.workOrderId) : undefined;
      if (assignedOperators && (!order?.assignedOperatorId || !assignedOperators.has(order.assignedOperatorId))) continue;
      const workOrder = input.readWorkOrderFields && order
        ? { code: order.code, title: order.title, priority: order.priority, status: order.status }
        : undefined;
      const knownPriority = WORK_ORDER_PRIORITIES.find((priority) => priority === workOrder?.priority);
      if (input.priority && input.priority !== (knownPriority ?? "unknown")) continue;
      if (!matchesSearch(dispatch, input.search, workOrder)) continue;
      eligible.push({ ...dispatch, workOrder });
    }

    const group = input.group;
    const filtered = group === "urgent"
      ? eligible.filter((dispatch) => dispatch.workOrder?.priority === "urgent")
      : group ? eligible.filter((dispatch) => (FIELD_DISPATCH_GROUP_STATUSES[group] as readonly FieldDispatchStatus[]).includes(dispatch.status))
      : eligible;
    let summary: FieldDispatchSummary | undefined;
    if (input.includeSummary) {
      const byStatus = new Map<string, number>();
      let urgent = 0;
      for (const dispatch of eligible) {
        byStatus.set(dispatch.status, (byStatus.get(dispatch.status) ?? 0) + 1);
        if (dispatch.workOrder?.priority === "urgent") urgent += 1;
      }
      summary = summarizeFieldDispatches(byStatus, urgent);
    }

    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
      summary,
    };
  }

  /** P01: synchronous commit alongside the memory OS writer; no recursive transition hooks. */
  async syncWorkOrderStage(workOrder: import("../work-orders/work-order.types.js").WorkOrder, actorUserId?: string): Promise<void> {
    const { getMemoryOperatorProfileRepositoryForTests } = await import("../operator-profiles/operator-profile.service.js");
    for (const current of this.dispatches.values()) {
      if (current.tenantId !== workOrder.tenantId || current.workOrderId !== workOrder.id) continue;
      const profile = await getMemoryOperatorProfileRepositoryForTests().findByUserId(workOrder.tenantId, current.operatorUserId);
      if (!matchesAssignedToActor(workOrder, { userId: current.operatorUserId, operatorProfileId: profile?.id })) continue;
      const status = dispatchStageForWorkOrder(workOrder.status, current.status);
      if (!status) continue;
      const now = new Date();
      const updated = applyTransitionPatch(current, { kind: "status", status, actorUserId }, now);
      const event = buildEvent(updated, {
        eventType: "field_dispatch_status_changed",
        fromStatus: current.status, toStatus: status, actorUserId,
        message: "Despacho atualizado pela evolução da ordem de serviço.", metadata: { source: "work_order" },
      }, now);
      this.dispatches.set(updated.id, updated);
      this.events.set(event.id, event);
    }
  }

  async findById(tenantId: string, dispatchId: string): Promise<FieldDispatch | undefined> {
    const dispatch = this.dispatches.get(dispatchId);
    return dispatch?.tenantId === tenantId ? dispatch : undefined;
  }

  // B-O6R-09 (P2 do plano v2) — o VENCEDOR CONDICIONAL na memória, com o mesmo contrato do Prisma: um mutex por despacho
  // serializa as transições; o predicado (status E técnico em que a transição foi validada) é conferido com o mutex
  // seguro; o gancho roda antes de aplicar; e a aplicação é síncrona. Zero linhas → `not_found` ou `conflict`.
  async transitionWithEvent(input: TransitionFieldDispatchInput, hooks?: FieldDispatchWriteHooks): Promise<FieldDispatchTransitionResult> {
    return this.withDispatchLock(input.dispatchId, async () => {
      const current = await this.findById(input.tenantId, input.dispatchId);
      if (!current) return { kind: "not_found" } as const;
      if (input.patch.kind === "accept" && hasCurrentOperatorAcceptance(current)
        && current.status === input.patch.status && current.operatorUserId === input.expected.operatorUserId) {
        if (hooks?.beforeCommit) await hooks.beforeCommit(current, { dispatches: this });
        return { kind: "noop" } as const;
      }
      if (current.status !== input.expected.status || current.operatorUserId !== input.expected.operatorUserId
        || (input.expected.towVehicleId !== undefined && current.towVehicleId !== input.expected.towVehicleId)) {
        return { kind: "conflict" } as const;
      }
      if (input.validateOnly) return { kind: "noop" } as const;
      const now = new Date();
      const dispatch = applyTransitionPatch(current, input.patch, now);
      const event = buildEvent(dispatch, input.event, now);
      const result = { kind: "ok", dispatch, event } as const;
      if (hooks?.beforeCommit) await hooks.beforeCommit(result.dispatch, { dispatches: this });
      this.dispatches.set(dispatch.id, dispatch);
      this.events.set(event.id, event);

      return result;
    });
  }

  async createEvent(input: CreateFieldDispatchEventInput): Promise<FieldDispatchEvent> {
    assertNotTransitionEventType(input.eventType);
    const event: FieldDispatchEvent = {
      id: randomUUID(),
      tenantId: input.tenantId,
      dispatchId: input.dispatchId,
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

  async listTimeline(tenantId: string, dispatchId: string): Promise<readonly FieldDispatchEvent[]> {
    return [...this.events.values()]
      .filter((event) => event.tenantId === tenantId && event.dispatchId === dispatchId)
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime());
  }

  async findSyncReceipt(tenantId: string, actorUserId: string, clientActionId: string): Promise<FieldDispatchEvent | undefined> {
    return [...this.events.values()].find(
      (event) =>
        event.tenantId === tenantId &&
        event.metadata[FIELD_DISPATCH_SYNC_RECEIPT_KEYS.clientActionId] === clientActionId &&
        event.metadata[FIELD_DISPATCH_SYNC_RECEIPT_KEYS.actorUserId] === actorUserId,
    );
  }

  reset(): void {
    this.dispatches.clear();
    this.events.clear();
    this.dispatchLocks.clear();
    this.dispatchIdByIdempotencyId.clear();
    this.pendingIdempotencyKeys.clear();
    this.idempotencyWaiters.clear();
  }

  private sortedDispatches(): FieldDispatch[] {
    return [...this.dispatches.values()].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  }

  // Uma fila por despacho (promessa encadeada pelo id): quem chega espera quem está na frente terminar.
  private async withDispatchLock<T>(dispatchId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.dispatchLocks.get(dispatchId) ?? Promise.resolve();
    const gate = { release: () => {} };
    const mine = new Promise<void>((resolve) => {
      gate.release = resolve;
    });
    const tail = previous.then(() => mine);
    this.dispatchLocks.set(dispatchId, tail);
    await previous;
    try {
      return await work();
    } finally {
      gate.release();
      if (this.dispatchLocks.get(dispatchId) === tail) this.dispatchLocks.delete(dispatchId);
    }
  }
}

function idempotencyIdOf(tenantId: string, createdBy: string | undefined, idempotencyKey: string): string {
  return JSON.stringify([tenantId, createdBy ?? null, idempotencyKey]);
}

function applyTransitionPatch(current: FieldDispatch, patch: FieldDispatchTransitionPatch, now: Date): FieldDispatch {
  if (patch.kind === "accept") return { ...current, status: patch.status, acceptedAt: now, reason: patch.reason ?? current.reason, observation: patch.observation ?? current.observation, updatedBy: patch.actorUserId, updatedAt: now };
  if (patch.kind === "vehicle") return { ...current, towVehicleId: patch.towVehicleId, metadata: patch.metadata, updatedBy: patch.actorUserId, updatedAt: now };
  if (patch.kind === "reassign") {
    return {
      ...current,
      operatorUserId: patch.operatorUserId,
      towVehicleId: patch.towVehicleId === undefined ? current.towVehicleId : patch.towVehicleId,
      metadata: patch.metadata ?? current.metadata,
      status: "reassigned",
      operatorAssignedAt: patch.operatorUserId === current.operatorUserId ? current.operatorAssignedAt : now,
      reason: patch.reason ?? current.reason,
      observation: patch.observation ?? current.observation,
      updatedBy: patch.actorUserId ?? current.updatedBy,
      updatedAt: now,
    };
  }

  return {
    ...current,
    status: patch.status,
    reason: patch.reason ?? current.reason,
    observation: patch.observation ?? current.observation,
    updatedBy: patch.actorUserId ?? current.updatedBy,
    updatedAt: now,
    acceptedAt: patch.status === "accepted" ? now : current.acceptedAt,
    onRouteAt: patch.status === "on_route" ? now : current.onRouteAt,
    arrivedAt: patch.status === "arrived" ? now : current.arrivedAt,
    inServiceAt: patch.status === "in_service" ? now : current.inServiceAt,
    completedAt: patch.status === "completed" ? now : current.completedAt,
    cancelledAt: patch.status === "cancelled" ? now : current.cancelledAt,
    failedAt: patch.status === "failed" ? now : current.failedAt,
  };
}

function buildEvent(dispatch: FieldDispatch, draft: FieldDispatchEventDraft, now: Date): FieldDispatchEvent {
  return {
    id: randomUUID(),
    tenantId: dispatch.tenantId,
    dispatchId: dispatch.id,
    workOrderId: dispatch.workOrderId,
    eventType: draft.eventType,
    fromStatus: draft.fromStatus,
    toStatus: draft.toStatus,
    actorUserId: draft.actorUserId,
    message: draft.message,
    metadata: draft.metadata ?? {},
    createdAt: now,
  };
}

export function summarizeFieldDispatches(byStatus: ReadonlyMap<string, number>, urgent: number): FieldDispatchSummary {
  const count = (group: keyof typeof FIELD_DISPATCH_GROUP_STATUSES) =>
    FIELD_DISPATCH_GROUP_STATUSES[group].reduce<number>((sum, status) => sum + (byStatus.get(status) ?? 0), 0);
  return {
    total: [...byStatus.values()].reduce((sum, value) => sum + value, 0),
    assigned: count("assigned"),
    inRoute: count("inRoute"),
    inService: count("inService"),
    completed: count("completed"),
    cancelled: count("cancelled"),
    urgent,
  };
}

function matchesSearch(
  dispatch: FieldDispatch,
  search: string | undefined,
  workOrder: ListFieldDispatchesResult["items"][number]["workOrder"],
): boolean {
  if (!search) return true;
  const normalized = search.toLowerCase();

  return [dispatch.id, dispatch.workOrderId, dispatch.operatorUserId, dispatch.observation, dispatch.reason, workOrder?.code, workOrder?.title]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(normalized));
}
