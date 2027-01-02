import type { Prisma, PrismaClient } from "@prisma/client";
import { findMobileStageReceipt, withMobileStageReceipt, type MobileStageReceiptInput, type MobileStageResult } from "./mobile-stage-receipt.js";

import { setTenantRlsContext, withTenantRls } from "../../database/rls.js";
import { PrismaAuthorityRemovalTrackingRepository } from "../authority/authority-removal-tracking.repository.js";
import { markDispatchedByWorkOrder } from "../authority/authority-removal-queue.repository.js";
import { WORK_ORDER_PRIORITIES } from "../work-orders/work-order.types.js";
import { workOrderAssignRepositoryForTx } from "../work-orders/work-order-scope.js";
import { isUniqueViolationOf } from "../inventory/inventory-prisma.repository.js";
import { deriveTowKmOnCompletion } from "../work-orders/work-order-prisma.repository.js";
import { isWorkOrderUuid } from "../work-orders/work-order.validators.js";
import { workOrderYardReadWhere } from "../work-orders/work-order-yard-scope.js";
import type {
  ChangeFieldDispatchStatusInput,
  CreateFieldDispatchInput,
  CreateFieldDispatchWithEventInput,
  FieldDispatch,
  FieldDispatchEvent,
  FieldDispatchEventType,
  FieldDispatchStatus,
  ListFieldDispatchesInput,
  ListFieldDispatchesResult,
  FindOperatorsForVehicleAtInput,
  OperatorAtFixTime,
  OperatorAtFixTimeCandidate,
  ReassignFieldDispatchInput,
  FieldDispatchCreateRequest,
  FieldDispatchIdempotencyMatch,
  FieldDispatchTransitionPatch,
  FieldDispatchTransitionResult,
  FieldDispatchTxScope,
  FieldDispatchWriteHooks,
  FindFieldDispatchByIdempotencyKeyInput,
  TransitionFieldDispatchInput,
} from "./field-dispatch.types.js";
import { FIELD_DISPATCH_GROUP_STATUSES, FIELD_DISPATCH_SYNC_RECEIPT_KEYS, FieldDispatchError, FieldDispatchIdempotencyKeyTakenError } from "./field-dispatch.types.js";
import {
  assertNotTransitionEventType,
  classifyOperatorsAtFixTime,
  hasCurrentOperatorAcceptance,
  summarizeFieldDispatches,
  type CreateFieldDispatchEventInput,
  type FieldDispatchRepository,
} from "./field-dispatch.repository.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

const ACTIVE_DISPATCH_INDEX = {
  name: "field_dispatches_one_active_per_work_order",
  columns: ["tenant_id", "work_order_id"],
};
const DISPATCH_IDEMPOTENCY_INDEX = {
  name: "field_dispatches_tenant_id_created_by_idempotency_key_key",
  columns: ["tenant_id", "created_by", "idempotency_key"],
};

// B-O6R-09 (P1/P4 do plano v2; Emenda 4, P5/P6) — a TRANSAÇÃO-MÃE. O despacho, o seu evento e a atribuição da OS são
// gravados numa transação só: o gancho (`beforeCommit`) recebe o escopo da mãe e atribui a OS pela MESMA `tx`
// (`txScope`). Dentro dela não há espera por nada de fora: nenhuma ida ao banco do caminho usa outra conexão (a T15 de 1
// conexão é a guarda). O semáforo das mães (R-POOL) e o marcador do commit perdido saíram com a Emenda 4: o motivo do
// primeiro (a mãe segurava 1 conexão e a atribuição pedia OUTRA) e o estado que o segundo relatava (a OS atribuída com a
// mãe perdida) deixaram de existir.
// Teto da mãe; dentro dela não há espera por nada de fora. Fica em 20 s: baixá-lo não é necessário para o conserto e
// mudaria o tempo das barreiras das suítes (Emenda 4 §E4.2.2, declarado).
export const FIELD_DISPATCH_HELD_TX_TIMEOUT_MS = 20_000;

// B-TRC-01 (plano do Traccar v2.1 §4.2; A2-12) — o operador da viatura no instante do fix. Recebe o `tx` da fase 2
// da ingestão (já sob o GUC da organização confirmada, com orçamento de tempo) e NÃO abre transação. Lê só os
// despachos cuja janela contém o instante: `accepted_at ≤ at` e `at` antes do primeiro entre `completed_at`,
// `cancelled_at` e `failed_at` que não for nulo. A regra de elegibilidade é `classifyOperatorsAtFixTime`.
// Ciclo 3 (J-B-TRC-01-ciclo2, (c′)-P1) — quando o despacho foi reatribuído DEPOIS do instante, o guincho que ele tinha
// no fix é desconhecido. Sem inventar histórico, qualquer evento de reatribuição posterior torna a resolução
// conservadoramente ambígua. O evento e a troca do guincho são gravados na mesma transação por `transitionWithEvent`.
export async function findOperatorsForVehicleAt(
  tx: Prisma.TransactionClient,
  input: FindOperatorsForVehicleAtInput,
): Promise<OperatorAtFixTime> {
  const candidates = await tx.$queryRaw<OperatorAtFixTimeCandidate[]>`
    SELECT d.operator_user_id::text AS "operatorUserId",
           d.operator_assigned_at AS "operatorAssignedAt",
           d.accepted_at AS "acceptedAt",
           d.created_at AS "vehicleAssignedAt",
           EXISTS (
             SELECT 1
               FROM field_dispatch_events e
              WHERE e.tenant_id = d.tenant_id
                AND e.dispatch_id = d.id
                AND e.event_type IN ('field_dispatch_reassigned', 'field_dispatch_vehicle_changed')
                AND e.created_at > ${input.at}
           ) AS "vehicleAssignedAfterFix"
      FROM field_dispatches d
      JOIN work_orders wo ON wo.tenant_id = d.tenant_id AND wo.id = d.work_order_id
     WHERE d.tenant_id = ${input.tenantId}::uuid
       AND d.tow_vehicle_id = ${input.vehicleId}::uuid
       AND d.accepted_at IS NOT NULL
       AND d.accepted_at <= ${input.at}
       AND (LEAST(d.completed_at, d.cancelled_at, d.failed_at) IS NULL
            OR ${input.at} < LEAST(d.completed_at, d.cancelled_at, d.failed_at))`;

  return classifyOperatorsAtFixTime(candidates);
}

/** Create the dispatch and its event within a transaction owned by the caller. */
export function createFieldDispatchWithEventInTx(
  tx: Prisma.TransactionClient,
  input: CreateFieldDispatchWithEventInput,
  hooks?: FieldDispatchWriteHooks,
) {
  return new PrismaFieldDispatchRepository(tx).createWithEvent(input, hooks);
}

// Só a leitura do histórico do carro. Quem precisa dela na própria transação usa esta classe: a crua, que grava sem
// evento, não sai deste arquivo.
export class VehicleCallHistoryReader {
  constructor(private readonly client: PrismaExecutor) {}

  async vehicleHistory(tenantId: string, vehicleId: string): Promise<import("./field-dispatch.types.js").VehicleCallHistory> {
    const snapshots = await this.client.$queryRaw<Array<Parameters<typeof mapFieldDispatchRecord>[0]>>`
      SELECT d.* FROM field_dispatches d WHERE d.tenant_id = ${tenantId}::uuid AND (d.tow_vehicle_id = ${vehicleId}::uuid OR EXISTS (
        SELECT 1 FROM field_dispatch_events e WHERE e.tenant_id = d.tenant_id AND e.dispatch_id = d.id
          AND (e.metadata->>'towVehicleId' = ${vehicleId} OR e.metadata->>'previousTowVehicleId' = ${vehicleId})))`;
    if (!snapshots.length) return { events: [], snapshots: [] };
    const events = await this.client.$queryRaw<Array<Parameters<typeof mapFieldDispatchEventRecord>[0] & { atKey: string }>>`
      SELECT e.*, to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS "atKey"
      FROM field_dispatch_events e WHERE e.tenant_id = ${tenantId}::uuid AND e.dispatch_id = ANY(${snapshots.map(row => row.id)}::uuid[])
      ORDER BY e.created_at ASC, e.id ASC`;
    return { snapshots: snapshots.map(mapFieldDispatchRecord), events: events.map((row, sequence) => ({ event: mapFieldDispatchEventRecord(row), sequence, atKey: row.atKey })) };
  }
}

export class PrismaFieldDispatchRepository implements Omit<FieldDispatchRepository, "vehicleHistory"> {
  async vehicleOfWorkOrders(tenantId: string, ids: readonly string[]): Promise<Map<string, { vehicleId: string | null; managed: boolean }>> {
    if (!ids.length) return new Map();
    const rows = await this.client.$queryRaw<Array<{ workOrderId: string; vehicleId: string | null; managed: boolean }>>`
      SELECT DISTINCT ON (work_order_id) work_order_id::text AS "workOrderId", tow_vehicle_id::text AS "vehicleId",
        bool_or(status NOT IN ('draft', 'completed')) OVER (PARTITION BY work_order_id) AS managed
      FROM field_dispatches WHERE tenant_id = ${tenantId}::uuid AND work_order_id = ANY(${[...ids]}::uuid[])
        AND status NOT IN ('failed', 'cancelled') ORDER BY work_order_id, created_at DESC, id DESC`;
    return new Map(rows.map(row => [row.workOrderId, { vehicleId: row.vehicleId, managed: row.managed }]));
  }
  constructor(private readonly client: PrismaExecutor) {}

  // O INSERT cru, preso a um `tx` (as fixtures do Traccar o usam direto, R-A9). B-O6R-09 (P3) — com chave, a violação do
  // índice único `(tenant_id, created_by, idempotency_key)` vira `FieldDispatchIdempotencyKeyTakenError`: o INSERT que
  // chega com a chave de uma transação ainda aberta ESPERA por ela no índice, e só falha se ela fizer commit.
  async create(input: CreateFieldDispatchInput, idempotencyKey?: string): Promise<FieldDispatch> {
    try {
      if (input.towVehicleId !== undefined) await this.assertTowVehicleAvailable(input.tenantId, input.towVehicleId, input.createdBy);
      const dispatch = await this.client.fieldDispatch.create({
        data: {
          tenant_id: input.tenantId,
          work_order_id: input.workOrderId,
          operator_user_id: input.operatorUserId,
          tow_vehicle_id: input.towVehicleId ?? null,
          status: input.status ?? "assigned",
          accepted_at: input.acceptedAt,
          observation: input.observation ?? null,
          reason: input.reason ?? null,
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
          idempotency_key: idempotencyKey ?? null,
          metadata: toJsonObject(input.metadata ?? {}),
        },
      });

      return mapFieldDispatchRecord(dispatch);
    } catch (error) {
      if (isUniqueViolationOf(error, ACTIVE_DISPATCH_INDEX)) {
        throw new FieldDispatchError(409, "FIELD_DISPATCH_CONFLICT", "active_dispatch_exists", "This work order already has an active dispatch.");
      }
      if (idempotencyKey !== undefined && isUniqueViolationOf(error, DISPATCH_IDEMPOTENCY_INDEX)) {
        throw new FieldDispatchIdempotencyKeyTakenError();
      }
      throw error;
    }
  }

  // B-O6R-09 (P3; R2-02 da crítica r2) — o despacho de uma chave e o pedido ORIGINAL dele, lido do evento
  // `field_dispatch_created` do mesmo despacho (que existe sempre que o despacho existe, por P1).
  async findByIdempotencyKey(input: FindFieldDispatchByIdempotencyKeyInput): Promise<FieldDispatchIdempotencyMatch | undefined> {
    const record = await this.client.fieldDispatch.findFirst({
      where: {
        tenant_id: input.tenantId,
        created_by: input.createdBy,
        idempotency_key: input.idempotencyKey,
      },
    });
    if (!record) return undefined;
    const created = await this.client.fieldDispatchEvent.findFirst({
      where: { tenant_id: input.tenantId, dispatch_id: record.id, event_type: "field_dispatch_created" },
      orderBy: [{ created_at: "asc" }],
    });

    return {
      dispatch: mapFieldDispatchRecord(record),
      original: created ? originalCreateRequest(mapFieldDispatchEventRecord(created)) : undefined,
    };
  }

  async list(input: ListFieldDispatchesInput): Promise<ListFieldDispatchesResult> {
    // B-WO-LEITURA — o alvo imposto ao papel de campo é o `actor.userId`; fora da forma de UUID ele não chega a consultar
    // (`operator_user_id` é `@db.Uuid`): página vazia, como `assignedToActorUuidOperatorIds` na lista de OS.
    if (input.operatorUserId !== undefined && !isWorkOrderUuid(input.operatorUserId)) {
      return {
        items: [], total: 0, limit: input.limit, offset: input.offset,
        summary: input.includeSummary ? summarizeFieldDispatches(new Map(), 0) : undefined,
      };
    }
    const baseWhere = buildWhere(input);
    const where = input.group ? { AND: [baseWhere, groupWhere(input.group, input.readWorkOrderFields)] } : baseWhere;
    const [items, total, byStatus, urgent] = await Promise.all([
      this.client.fieldDispatch.findMany({
        where,
        orderBy: [
          { created_at: "desc" },
          { id: "desc" },
        ],
        take: input.limit,
        skip: input.offset,
        include: { work_order: input.readWorkOrderFields ? { select: { code: true, title: true, priority: true, status: true } } : false },
      }),
      this.client.fieldDispatch.count({ where }),
      input.includeSummary ? this.client.fieldDispatch.groupBy({ by: ["status"], where: baseWhere, _count: { _all: true } }) : undefined,
      input.includeSummary && input.readWorkOrderFields
        ? this.client.fieldDispatch.count({ where: { AND: [baseWhere, groupWhere("urgent", true)] } })
        : 0,
    ]);

    return {
      items: items.map((item) => ({ ...mapFieldDispatchRecord(item), workOrder: item.work_order })),
      total,
      limit: input.limit,
      offset: input.offset,
      summary: byStatus ? summarizeFieldDispatches(new Map(byStatus.map((row) => [row.status, row._count._all])), urgent) : undefined,
    };
  }

  async findById(tenantId: string, dispatchId: string): Promise<FieldDispatch | undefined> {
    const dispatch = await this.client.fieldDispatch.findFirst({
      where: {
        tenant_id: tenantId,
        id: dispatchId,
      },
    });

    return dispatch ? mapFieldDispatchRecord(dispatch) : undefined;
  }

  async changeStatus(input: ChangeFieldDispatchStatusInput): Promise<FieldDispatch | undefined> {
    const now = new Date();
    const updated = await this.client.fieldDispatch.updateManyAndReturn({
      where: {
        tenant_id: input.tenantId,
        id: input.dispatchId,
      },
      data: compactRecord({
        status: input.status,
        reason: input.reason,
        observation: input.observation,
        updated_by: input.actorUserId,
        accepted_at: input.status === "accepted" ? now : undefined,
        on_route_at: input.status === "on_route" ? now : undefined,
        arrived_at: input.status === "arrived" ? now : undefined,
        in_service_at: input.status === "in_service" ? now : undefined,
        completed_at: input.status === "completed" ? now : undefined,
        cancelled_at: input.status === "cancelled" ? now : undefined,
        failed_at: input.status === "failed" ? now : undefined,
      }),
    });

    return updated[0] ? mapFieldDispatchRecord(updated[0]) : undefined;
  }

  async reassign(input: ReassignFieldDispatchInput): Promise<FieldDispatch | undefined> {
    const updated = await this.client.fieldDispatch.updateManyAndReturn({
      where: {
        tenant_id: input.tenantId,
        id: input.dispatchId,
      },
      data: compactRecord({
        operator_user_id: input.operatorUserId,
        tow_vehicle_id: input.towVehicleId,
        status: "reassigned",
        reason: input.reason,
        observation: input.observation,
        updated_by: input.actorUserId,
      }),
    });

    return updated[0] ? mapFieldDispatchRecord(updated[0]) : undefined;
  }

  // B-O6R-09 (P2 do plano v2; achado A1 da crítica r1) — preso a um `tx`. O UPDATE é CONDICIONAL ao status E ao técnico
  // em que a transição foi validada: sob READ COMMITTED, quem chega depois espera a linha e reavalia o `where` sobre a
  // versão que o vencedor gravou — zero linhas, sem evento. Uma linha → o evento → o gancho (a atribuição da OS).
  async transitionWithEvent(input: TransitionFieldDispatchInput, hooks?: FieldDispatchWriteHooks): Promise<FieldDispatchTransitionResult> {
    if (input.validateOnly) {
      const dispatch = await this.findById(input.tenantId, input.dispatchId);
      if (dispatch) await this.lockWorkOrderForTransition(input.tenantId, dispatch.workOrderId);
      const current = await this.client.fieldDispatch.findFirst({
        where: { tenant_id: input.tenantId, id: input.dispatchId },
        select: { status: true, operator_user_id: true, tow_vehicle_id: true },
      });
      if (!current) return { kind: "not_found" };
      return current.status === input.expected.status && current.operator_user_id === input.expected.operatorUserId
        && (input.expected.towVehicleId === undefined || current.tow_vehicle_id === input.expected.towVehicleId)
        ? { kind: "noop" } : { kind: "conflict" };
    }
    if ((input.patch.kind === "reassign" || input.patch.kind === "vehicle") && input.patch.towVehicleId) {
      await this.assertTowVehicleAvailable(input.tenantId, input.patch.towVehicleId, input.patch.actorUserId);
    } else if (input.patch.kind === "status" && input.expected.status === "draft" && input.patch.status === "assigned") {
      const current = await this.findById(input.tenantId, input.dispatchId);
      if (current?.towVehicleId) await this.assertTowVehicleAvailable(input.tenantId, current.towVehicleId, input.patch.actorUserId);
    }
    // A comparação entre colunas preserva os microssegundos do PostgreSQL no CAS.
    // O Date do JavaScript não serve como igualdade para operator_assigned_at.
    const acceptance = input.patch.kind === "accept" ? await this.findById(input.tenantId, input.dispatchId) : undefined;
    const updated = acceptance && hasCurrentOperatorAcceptance(acceptance) ? [] : await this.client.fieldDispatch.updateManyAndReturn({
      where: {
        tenant_id: input.tenantId,
        id: input.dispatchId,
        status: input.expected.status,
        ...(input.patch.kind === "accept" ? {
          OR: [
            { accepted_at: null },
            { operator_assigned_at: null },
            { accepted_at: { lt: this.client.fieldDispatch.fields.operator_assigned_at } },
          ],
        } : {}),
        operator_user_id: input.expected.operatorUserId,
        ...(input.expected.towVehicleId !== undefined ? { tow_vehicle_id: input.expected.towVehicleId } : {}),
      },
      data: transitionData(input.patch, new Date()),
    });
    if (!updated[0] && input.patch.kind === "accept") {
      const observed = await this.findById(input.tenantId, input.dispatchId);
      if (observed && hasCurrentOperatorAcceptance(observed) && observed.status === input.patch.status && observed.operatorUserId === input.expected.operatorUserId) {
        // CAS sem linha não segura o despacho. A repetição pode esperar a OS sem
        // inverter a ordem de travas; releia o despacho depois da espera.
        await this.lockWorkOrderForTransition(input.tenantId, observed.workOrderId, true);
        const current = await this.findById(input.tenantId, input.dispatchId);
        if (current && hasCurrentOperatorAcceptance(current) && current.status === input.patch.status && current.operatorUserId === input.expected.operatorUserId) {
          if (hooks?.beforeCommit) await hooks.beforeCommit(current, this.txScope());
          return { kind: "noop" };
        }
      }
    }
    if (!updated[0]) {
      const exists = await this.client.fieldDispatch.findFirst({
        where: { tenant_id: input.tenantId, id: input.dispatchId },
        select: { id: true },
      });
      return exists ? { kind: "conflict" } : { kind: "not_found" };
    }
    const dispatch = mapFieldDispatchRecord(updated[0]);
    const event = await this.insertEvent({
      ...input.event,
      tenantId: dispatch.tenantId,
      dispatchId: dispatch.id,
      workOrderId: dispatch.workOrderId,
    });
    // A ponte da OS segura OS → despacho. Aqui o CAS segura primeiro o despacho; nunca esperamos
    // pela OS mantendo essa linha: NOWAIT devolve falha passageira e a mãe desfaz CAS/evento por inteiro.
    // O gancho só lê/revalida/atribui a OS DEPOIS de obter a trava, na mesma transação.
    if (hooks?.beforeCommit || (input.patch.kind === "status" && ["accepted", "arrived", "in_service", "completed"].includes(input.patch.status))) {
      await this.lockWorkOrderForTransition(input.tenantId, dispatch.workOrderId);
    }
    const result = { kind: "ok", dispatch, event } as const;
    if (hooks?.beforeCommit) await hooks.beforeCommit(result.dispatch, this.txScope());

    return result;
  }

  private async lockWorkOrderForTransition(tenantId: string, workOrderId: string, wait = false): Promise<void> {
    try {
      // NO KEY UPDATE é compatível com a FK do evento, inclusive de outro despacho da mesma OS.
      if (wait) await this.client.$queryRaw`SELECT id FROM work_orders WHERE tenant_id = ${tenantId}::uuid AND id = ${workOrderId}::uuid FOR NO KEY UPDATE`;
      else await this.client.$queryRaw`SELECT id FROM work_orders WHERE tenant_id = ${tenantId}::uuid AND id = ${workOrderId}::uuid FOR NO KEY UPDATE NOWAIT`;
    } catch (error) {
      const record = error as { code?: unknown; meta?: { code?: unknown; driverAdapterError?: { cause?: { code?: unknown; originalCode?: unknown } } }; cause?: { code?: unknown; originalCode?: unknown } } | null;
      const codes = [record?.code, record?.meta?.code, record?.meta?.driverAdapterError?.cause?.code, record?.meta?.driverAdapterError?.cause?.originalCode, record?.cause?.code, record?.cause?.originalCode];
      if (codes.includes("55P03")) {
        throw new FieldDispatchError(503, "SERVICE_UNAVAILABLE", "sync_busy", "O sistema está ocupado. Tente de novo em instantes.");
      }
      throw error;
    }
    const cancelled = await this.client.authorityRemovalRequest.findFirst({
      where: { tenant_id: tenantId, work_order_id: workOrderId, status: "CANCELLED" },
      select: { id: true },
    });
    if (cancelled) throw new FieldDispatchError(409, "FIELD_DISPATCH_CONFLICT", "call_cancelled", "The associated call is cancelled.");
  }

  private async assertTowVehicleAvailable(tenantId: string, towVehicleId: string, actorUserId?: string): Promise<void> {
    const { readEffectiveReachInTx } = await import("../core-saas/access-scope/effective-reach.js");
    const scope = await readEffectiveReachInTx(this.client as Prisma.TransactionClient, { tenantId, userId: actorUserId ?? "00000000-0000-4000-8000-000000000000" });
    const rows = await this.client.$queryRaw<Array<{ id: string }>>`
      SELECT v.id::text AS id
        FROM vehicles v
       WHERE v.tenant_id = ${tenantId}::uuid
         AND v.id = ${towVehicleId}::uuid
         AND v.is_active = true -- TOW_VEHICLE_AVAILABLE
         AND (${scope.organizationWide}::boolean OR v.base_yard_id IS NULL OR v.base_yard_id = ANY(${[...scope.yardIds]}::uuid[]))
       LIMIT 1
       FOR SHARE OF v`;
    if (rows.length === 1) {
      // A consulta vem depois do FOR SHARE; confirmar oficina toma FOR UPDATE na mesma viatura.
      const maintenance = await this.client.$queryRaw<Array<{ active: boolean }>>`
        SELECT EXISTS (SELECT 1 FROM maintenance_orders WHERE tenant_id = ${tenantId}::uuid AND vehicle_id = ${towVehicleId}::uuid
          AND is_active AND (status = 'em_execucao' OR workshop_status IN ('confirmed', 'in_service'))) AS active`;
      if (!maintenance[0]?.active) return;
    }
    throw new FieldDispatchError(
      422,
      "FIELD_DISPATCH_TOW_VEHICLE_UNAVAILABLE",
      "tow_vehicle_unavailable",
      "Este veículo não está disponível.",
    );
  }

  // B-O6R-09 — preso a um `tx`: o despacho, o evento e o gancho, nesta ordem. O gancho (a atribuição da OS) vem por
  // ÚLTIMO, para que uma falha no evento nunca chegue a atribuir.
  async createWithEvent(
    input: CreateFieldDispatchWithEventInput,
    hooks?: FieldDispatchWriteHooks,
  ): Promise<{ readonly dispatch: FieldDispatch; readonly event: FieldDispatchEvent }> {
    const dispatch = await this.create(input.dispatch, input.idempotencyKey);
    const event = await this.insertEvent({
      ...input.event,
      tenantId: dispatch.tenantId,
      dispatchId: dispatch.id,
      workOrderId: dispatch.workOrderId,
    });
    if (hooks?.beforeCommit) await hooks.beforeCommit(dispatch, this.txScope());

    return { dispatch, event };
  }

  // Só a auditoria `field_dispatch_checklist_run_failed` (e as fixtures); os 4 tipos obrigatórios são recusados aqui.
  async createEvent(input: CreateFieldDispatchEventInput): Promise<FieldDispatchEvent> {
    assertNotTransitionEventType(input.eventType);

    return this.insertEvent(input);
  }

  // Emenda 4 — o escopo da mãe para o gancho: o repositório de OS e este próprio repositório, os dois presos ao `tx`. O
  // cast é seguro PORQUE só `createWithEvent` e `transitionWithEvent` o chamam, e os dois só rodam presos ao `tx` da
  // mãe (`RlsPrismaFieldDispatchRepository`); a guarda (vii) congela o único chamador de `workOrderAssignRepositoryForTx`.
  private txScope(): FieldDispatchTxScope {
    return { workOrders: workOrderAssignRepositoryForTx(this.client as Prisma.TransactionClient), dispatches: this };
  }

  private async insertEvent(input: CreateFieldDispatchEventInput): Promise<FieldDispatchEvent> {
    const event = await this.client.fieldDispatchEvent.create({
      data: {
        tenant_id: input.tenantId,
        dispatch_id: input.dispatchId,
        work_order_id: input.workOrderId,
        event_type: input.eventType,
        from_status: input.fromStatus ?? null,
        to_status: input.toStatus ?? null,
        actor_user_id: input.actorUserId ?? null,
        message: input.message,
        metadata: toJsonObject(input.metadata ?? {}),
      },
    });

    return mapFieldDispatchEventRecord(event);
  }

  async listTimeline(tenantId: string, dispatchId: string): Promise<readonly FieldDispatchEvent[]> {
    const events = await this.client.fieldDispatchEvent.findMany({
      where: {
        tenant_id: tenantId,
        dispatch_id: dispatchId,
      },
      orderBy: [
        { created_at: "asc" },
      ],
    });

    return events.map(mapFieldDispatchEventRecord);
  }

  async findSyncReceipt(tenantId: string, actorUserId: string, clientActionId: string): Promise<FieldDispatchEvent | undefined> {
    const event = await this.client.fieldDispatchEvent.findFirst({
      where: {
        tenant_id: tenantId,
        AND: [
          { metadata: { path: [FIELD_DISPATCH_SYNC_RECEIPT_KEYS.clientActionId], equals: clientActionId } },
          { metadata: { path: [FIELD_DISPATCH_SYNC_RECEIPT_KEYS.actorUserId], equals: actorUserId } },
        ],
      },
      orderBy: [{ created_at: "asc" }],
    });

    return event ? mapFieldDispatchEventRecord(event) : undefined;
  }
}

export class RlsPrismaFieldDispatchRepository implements FieldDispatchRepository {
  vehicleHistory(tenantId: string, vehicleId: string): Promise<import("./field-dispatch.types.js").VehicleCallHistory> {
    return withTenantRls(this.prismaClient, tenantId, tx => new VehicleCallHistoryReader(tx).vehicleHistory(tenantId, vehicleId));
  }
  vehicleOfWorkOrders(tenantId: string, ids: readonly string[]): Promise<Map<string, { vehicleId: string | null; managed: boolean }>> {
    return withTenantRls(this.prismaClient, tenantId, tx => new PrismaFieldDispatchRepository(tx).vehicleOfWorkOrders(tenantId, ids));
  }
  constructor(private readonly prismaClient: PrismaClient) {}

  async readOwnTowTracking(tenantId: string, dispatchId: string, operatorUserId: string) {
    const [snapshot] = await withTenantRls(this.prismaClient, tenantId, (tx) =>
      tx.$queryRaw<Array<{ terminal: boolean; capturedAt: Date | null }>>`
        SELECT (d.status IN ('completed', 'cancelled', 'failed') OR EXISTS (
                 SELECT 1 FROM work_order_events e
                  WHERE e.tenant_id = d.tenant_id
                    AND e.work_order_id = d.work_order_id
                    AND e.event_type = 'work_order_yard_arrival'
               )) AS terminal,
               (
                 SELECT MAX(receipt.fix_time)
                   FROM traccar_ingress_receipts receipt
                   JOIN field_operator_locations location
                     ON location.tenant_id = receipt.tenant_id AND location.id = receipt.location_id
                  WHERE receipt.tenant_id = d.tenant_id
                    AND receipt.vehicle_id = d.tow_vehicle_id
                    AND location.operator_user_id = d.operator_user_id
                    AND receipt.fix_time >= d.accepted_at
                    AND receipt.fix_time >= d.operator_assigned_at
               ) AS "capturedAt"
          FROM field_dispatches d
         WHERE d.tenant_id = ${tenantId}::uuid
           AND d.id = ${dispatchId}::uuid
           AND d.operator_user_id = ${operatorUserId}::uuid
      `,
    );
    if (!snapshot || snapshot.terminal || !snapshot.capturedAt) return snapshot;
    const allowed = await new PrismaAuthorityRemovalTrackingRepository(this.prismaClient)
      .canShowTracking(tenantId, new Date());
    return allowed ? snapshot : { terminal: false, capturedAt: null };
  }

  // A transação-mãe da criação: `$transaction` com `timeout` explícito e o GUC da organização como 1ª instrução.
  async createWithEvent(
    input: CreateFieldDispatchWithEventInput,
    hooks?: FieldDispatchWriteHooks,
  ): Promise<{ readonly dispatch: FieldDispatch; readonly event: FieldDispatchEvent }> {
    return this.prismaClient.$transaction(
      async (tx) => {
        await setTenantRlsContext(tx, input.dispatch.tenantId);
        const repository = new PrismaFieldDispatchRepository(tx);
        const { tenantId, workOrderId, status } = input.dispatch;
        const beforeCommit = hooks?.beforeCommit;
        if (!beforeCommit) return repository.createWithEvent(input, hooks);

        // Hold the OS before inserting into the unique active-dispatch index. Claim holds
        // the call first and backs out if the OS is already locked.
        await tx.$queryRaw`
          SELECT id FROM work_orders
          WHERE tenant_id = ${tenantId}::uuid AND id = ${workOrderId}::uuid
          FOR NO KEY UPDATE
        `;
        return repository.createWithEvent(input, {
          ...hooks,
          beforeCommit: async (dispatch, scope) => {
            await beforeCommit(dispatch, scope);
            if (status === "assigned") await markDispatchedByWorkOrder(tx, tenantId, workOrderId);
          },
        });
      },
      { timeout: FIELD_DISPATCH_HELD_TX_TIMEOUT_MS },
    );
  }

  // A transação-mãe da mudança de status e da reatribuição, na mesma forma da criação.
  async transitionWithEvent(input: TransitionFieldDispatchInput, hooks?: FieldDispatchWriteHooks): Promise<FieldDispatchTransitionResult> {
    return this.prismaClient.$transaction(
      async (tx) => {
        await setTenantRlsContext(tx, input.tenantId);
        return new PrismaFieldDispatchRepository(tx).transitionWithEvent(input, hooks);
      },
      { timeout: FIELD_DISPATCH_HELD_TX_TIMEOUT_MS },
    );
  }

  findMobileStageReceipt(input: MobileStageReceiptInput): Promise<MobileStageResult | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => findMobileStageReceipt(tx, input));
  }

  transitionMobileStage(input: TransitionFieldDispatchInput, receipt: MobileStageReceiptInput, workOrderId: string): Promise<MobileStageResult> {
    return this.prismaClient.$transaction(async (tx) => {
      await setTenantRlsContext(tx, input.tenantId);
      return withMobileStageReceipt(tx, receipt, async () => {
        const result = await new PrismaFieldDispatchRepository(tx).transitionWithEvent(input);
        if (result.kind === "not_found") throw new FieldDispatchError(404, "FIELD_DISPATCH_NOT_FOUND", "not_found", "Dispatch was not found.");
        if (result.kind === "conflict") throw new FieldDispatchError(409, "FIELD_DISPATCH_STATUS_CONFLICT", "dispatch_changed_concurrently", "Dispatch changed; reload and try again.");
        if ((result.kind === "ok" || result.kind === "noop") && input.patch.kind === "status" && input.patch.status === "completed") {
          const completedWorkOrderId = result.kind === "ok" ? result.dispatch.workOrderId : workOrderId;
          if (input.mileage && (input.mileage.start !== undefined || input.mileage.end !== undefined)) {
            // A OS já está travada por transitionWithEvent. Preserve a validação de faixa do caminho de km,
            // mas não impeça a etapa quando o aplicativo enviou odômetros inconsistentes.
            const current = await tx.workOrder.findFirst({
              where: { tenant_id: input.tenantId, id: completedWorkOrderId },
              select: { mileage_start: true, mileage_end: true },
            });
            if (!current) throw new FieldDispatchError(404, "FIELD_DISPATCH_NOT_FOUND", "not_found", "Work order was not found.");
            const mileageStart = result.kind === "noop" && current.mileage_start !== null ? undefined : input.mileage.start;
            const mileageEnd = result.kind === "noop" && current.mileage_end !== null ? undefined : input.mileage.end;
            if (mileageStart === undefined && mileageEnd === undefined) return { dispatchId: input.dispatchId, workOrderId: completedWorkOrderId };
            const start = mileageStart ?? (current.mileage_start === null ? undefined : Number(current.mileage_start));
            const end = mileageEnd ?? (current.mileage_end === null ? undefined : Number(current.mileage_end));
            if (start !== undefined && end !== undefined && end < start) {
              return { dispatchId: input.dispatchId, workOrderId: completedWorkOrderId };
            }
            const updated = await tx.workOrder.updateManyAndReturn({
              where: { tenant_id: input.tenantId, id: completedWorkOrderId },
              data: { mileage_start: mileageStart, mileage_end: mileageEnd, mileage_source: "app", updated_by: receipt.actorUserId },
            });
            if (!updated[0]) throw new FieldDispatchError(404, "FIELD_DISPATCH_NOT_FOUND", "not_found", "Work order was not found.");
            await tx.workOrderEvent.create({ data: {
              tenant_id: input.tenantId, work_order_id: completedWorkOrderId,
              event_type: "work_order_mileage_updated", actor_user_id: receipt.actorUserId,
              message: "Quilometragem da ordem de servico atualizada.",
              metadata: { source: "app", mileageStart: updated[0].mileage_start === null ? null : Number(updated[0].mileage_start), mileageEnd: updated[0].mileage_end === null ? null : Number(updated[0].mileage_end) },
            } });
          }
          await deriveTowKmOnCompletion(tx, input.tenantId, completedWorkOrderId);
        }
        return { dispatchId: input.dispatchId, workOrderId: result.kind === "ok" ? result.dispatch.workOrderId : workOrderId };
      });
    }, { timeout: FIELD_DISPATCH_HELD_TX_TIMEOUT_MS });
  }

  list(input: ListFieldDispatchesInput): Promise<ListFieldDispatchesResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFieldDispatchRepository(tx).list(input));
  }

  findById(tenantId: string, dispatchId: string): Promise<FieldDispatch | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFieldDispatchRepository(tx).findById(tenantId, dispatchId));
  }

  findByIdempotencyKey(input: FindFieldDispatchByIdempotencyKeyInput): Promise<FieldDispatchIdempotencyMatch | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFieldDispatchRepository(tx).findByIdempotencyKey(input));
  }

  createEvent(input: CreateFieldDispatchEventInput): Promise<FieldDispatchEvent> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFieldDispatchRepository(tx).createEvent(input));
  }

  listTimeline(tenantId: string, dispatchId: string): Promise<readonly FieldDispatchEvent[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFieldDispatchRepository(tx).listTimeline(tenantId, dispatchId));
  }

  findSyncReceipt(tenantId: string, actorUserId: string, clientActionId: string): Promise<FieldDispatchEvent | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaFieldDispatchRepository(tx).findSyncReceipt(tenantId, actorUserId, clientActionId),
    );
  }
}

export async function createPrismaFieldDispatchRepository(): Promise<RlsPrismaFieldDispatchRepository> {
  const { prisma } = await import("../../database/prisma.js");

  return new RlsPrismaFieldDispatchRepository(prisma);
}

function groupWhere(group: NonNullable<ListFieldDispatchesInput["group"]>, readWorkOrderFields = false): Prisma.FieldDispatchWhereInput {
  if (group === "urgent") return readWorkOrderFields ? { work_order: { priority: "urgent" } } : { OR: [] };
  return { status: { in: [...FIELD_DISPATCH_GROUP_STATUSES[group]] } };
}

function buildWhere(input: ListFieldDispatchesInput): Prisma.FieldDispatchWhereInput {
  const and: Prisma.FieldDispatchWhereInput[] = [];
  // A relação pode receber mais de um predicado de alcance e de filtro ao mesmo tempo.
  if (input.workOrderAssignedOperatorIn) {
    and.push({ work_order: { assigned_operator_id: { in: input.workOrderAssignedOperatorIn.filter(isWorkOrderUuid) } } });
  }
  if (input.workOrderYardRead) {
    and.push({ work_order: workOrderYardReadWhere(input.workOrderYardRead) }); // OS-PATIO:despacho-lista
  }
  if (input.priority) {
    if (input.readWorkOrderFields) {
      and.push({ work_order: { priority: input.priority === "unknown" ? { notIn: [...WORK_ORDER_PRIORITIES] } : input.priority } });
    } else if (input.priority !== "unknown") {
      and.push({ OR: [] });
    }
  }
  if (input.search) {
    const text = { contains: input.search, mode: "insensitive" } as const;
    const matches: Prisma.FieldDispatchWhereInput[] = [{ observation: text }, { reason: text }];
    if (isWorkOrderUuid(input.search)) {
      matches.push({ id: input.search }, { work_order_id: input.search }, { operator_user_id: input.search });
    }
    if (input.readWorkOrderFields) {
      matches.push({ work_order: { OR: [{ code: text }, { title: text }] } });
    }
    and.push({ OR: matches });
  }
  return {
    tenant_id: input.tenantId,
    status: input.status,
    work_order_id: input.workOrderId,
    operator_user_id: input.operatorUserId,
    AND: and,
  };
}

function mapFieldDispatchRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly work_order_id: string;
  readonly operator_user_id: string;
  readonly tow_vehicle_id: string | null;
  readonly status: string;
  readonly observation: string | null;
  readonly reason: string | null;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly accepted_at: Date | null;
  readonly operator_assigned_at?: Date | null;
  readonly on_route_at: Date | null;
  readonly arrived_at: Date | null;
  readonly in_service_at: Date | null;
  readonly completed_at: Date | null;
  readonly cancelled_at: Date | null;
  readonly failed_at: Date | null;
  readonly metadata: unknown;
  readonly created_at: Date;
  readonly updated_at: Date;
}): FieldDispatch {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    workOrderId: record.work_order_id,
    operatorUserId: record.operator_user_id,
    towVehicleId: record.tow_vehicle_id,
    status: record.status as FieldDispatchStatus,
    observation: record.observation ?? undefined,
    reason: record.reason ?? undefined,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    acceptedAt: record.accepted_at ?? undefined,
    operatorAssignedAt: record.operator_assigned_at ?? null,
    onRouteAt: record.on_route_at ?? undefined,
    arrivedAt: record.arrived_at ?? undefined,
    inServiceAt: record.in_service_at ?? undefined,
    completedAt: record.completed_at ?? undefined,
    cancelledAt: record.cancelled_at ?? undefined,
    failedAt: record.failed_at ?? undefined,
    metadata: isRecord(record.metadata) ? record.metadata : {},
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function mapFieldDispatchEventRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly dispatch_id: string;
  readonly work_order_id: string;
  readonly event_type: string;
  readonly from_status: string | null;
  readonly to_status: string | null;
  readonly actor_user_id: string | null;
  readonly message: string;
  readonly metadata: unknown;
  readonly created_at: Date;
}): FieldDispatchEvent {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    dispatchId: record.dispatch_id,
    workOrderId: record.work_order_id,
    eventType: record.event_type as FieldDispatchEventType,
    fromStatus: (record.from_status as FieldDispatchStatus | null) ?? undefined,
    toStatus: (record.to_status as FieldDispatchStatus | null) ?? undefined,
    actorUserId: record.actor_user_id ?? undefined,
    message: record.message,
    metadata: isRecord(record.metadata) ? record.metadata : {},
    createdAt: record.created_at,
  };
}

function originalCreateRequest(event: FieldDispatchEvent): FieldDispatchCreateRequest | undefined {
  const operatorUserId = event.metadata.operatorUserId;
  const towVehicleId = event.metadata.towVehicleId;
  if (!event.toStatus || typeof operatorUserId !== "string") return undefined;
  return {
    workOrderId: event.workOrderId,
    operatorUserId,
    towVehicleId: typeof towVehicleId === "string" ? towVehicleId : undefined,
    status: event.toStatus,
  };
}

function transitionData(patch: FieldDispatchTransitionPatch, now: Date) {
  if (patch.kind === "accept") return compactRecord({ status: patch.status, accepted_at: now, updated_by: patch.actorUserId, reason: patch.reason, observation: patch.observation });
  if (patch.kind === "vehicle") return { tow_vehicle_id: patch.towVehicleId, metadata: patch.metadata as Prisma.InputJsonObject, updated_by: patch.actorUserId };
  if (patch.kind === "reassign") {
    return compactRecord({
      operator_user_id: patch.operatorUserId,
      tow_vehicle_id: patch.towVehicleId,
      metadata: patch.metadata as Prisma.InputJsonObject | undefined,
      status: "reassigned",
      reason: patch.reason,
      observation: patch.observation,
      updated_by: patch.actorUserId,
    });
  }

  return compactRecord({
    status: patch.status,
    reason: patch.reason,
    observation: patch.observation,
    updated_by: patch.actorUserId,
    accepted_at: patch.status === "accepted" ? now : undefined,
    on_route_at: patch.status === "on_route" ? now : undefined,
    arrived_at: patch.status === "arrived" ? now : undefined,
    in_service_at: patch.status === "in_service" ? now : undefined,
    completed_at: patch.status === "completed" ? now : undefined,
    cancelled_at: patch.status === "cancelled" ? now : undefined,
    failed_at: patch.status === "failed" ? now : undefined,
  });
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
