import { createHash } from "node:crypto";
import { isTransientDbError } from "../../database/transient-db-error.js";

import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import { publicErrorMessage } from "../../infra/logging/public-error.js";
import { createDefaultFieldDispatchService, type FieldDispatchService } from "../field-dispatch/field-dispatch.service.js";
import { createDefaultNotificationService, type NotificationService } from "../notifications/notification.service.js";
import type { ApprovalRepository } from "../work-orders/approval.repository.js";
import { toWorkOrderDto } from "../work-orders/work-order.dto.js";
import {
  createDefaultWorkOrderService,
  type FieldRequestOutcome,
  type WorkOrderService,
} from "../work-orders/work-order.service.js";
import { isYardChoiceRefusal, WORK_ORDER_CREATE_ACTION_TYPE, type FieldCreateOutcome } from "../work-orders/work-order-create-unit.js";
import { isCheckinRefusal } from "../work-orders/work-order.checkin.js";
import {
  TOW_INTAKE_ACTION_TYPE,
  TOW_INTAKE_PERMISSIONS,
} from "../work-orders/work-order.tow-intake.js";
import {
  ASSIGNMENT_CHANGED_CONFLICT_TYPE,
  ASSIGNMENT_CHANGED_NEXT_ACTION,
  isPreviouslyAssignedRefusal,
  WorkOrderError,
  type WorkOrder,
} from "../work-orders/work-order.types.js";

type RawRecord = Record<string, unknown>;

type MobileWorkOrderActionOutcome = "accepted" | "rejected" | "conflict" | "already_applied";

type MobileWorkOrderAction = {
  readonly client_action_id: string;
  readonly type: string;
  readonly payload: RawRecord;
  readonly local_created_at?: string;
};

type MobileWorkOrderActionResult = {
  readonly client_action_id: string;
  readonly type?: string;
  readonly status: MobileWorkOrderActionOutcome;
  readonly work_order_id?: string;
  readonly server_state?: ReturnType<typeof toWorkOrderDto>;
  readonly error?: {
    readonly code: string;
    readonly reason: string;
    readonly message: string;
  };
  readonly conflict?: {
    readonly conflict_type: string;
    readonly server_id?: string;
    readonly local: RawRecord;
    readonly remote?: RawRecord;
    readonly next_action: string;
  };
};

/**
 * B-SAN3-16 — o que o lote usa além do serviço de OS, injetável nos testes (falha da fila de Aprovações). Padrão: os
 * serviços de runtime. A rota (`mobile.routes.ts`) não muda.
 */
export type MobileWorkOrderSyncDeps = {
  readonly approvals?: (unit: Pick<ApprovalRepository, "request">) => Promise<Pick<ApprovalRepository, "request">>;
  readonly notifications?: () => Promise<Pick<NotificationService, "createNotification">>;
  readonly dispatches?: () => Promise<Pick<FieldDispatchService, "changeStageFromMobile">>;
};

type ResolvedMobileWorkOrderSyncDeps = {
  readonly approvals: (unit: Pick<ApprovalRepository, "request">) => Promise<Pick<ApprovalRepository, "request">>;
  readonly notifications: () => Promise<Pick<NotificationService, "createNotification">>;
  readonly dispatches: () => Promise<Pick<FieldDispatchService, "changeStageFromMobile">>;
};

type MobileWorkOrderSyncReceipt = {
  readonly fingerprint: string;
  readonly result: MobileWorkOrderActionResult;
};

export type MobileWorkOrderSyncResponse = {
  readonly contract: {
    readonly name: "mobile_work_order_actions_sync";
    readonly version: "2026-11-14.b-san3-16";
    readonly status: "implemented";
  };
  readonly client_batch_id: string | null;
  readonly tenant_id: string;
  readonly server_time: string;
  readonly summary: {
    readonly received: number;
    readonly accepted: number;
    readonly rejected: number;
    readonly conflicts: number;
    readonly already_applied: number;
  };
  readonly accepted: readonly MobileWorkOrderActionResult[];
  readonly rejected: readonly MobileWorkOrderActionResult[];
  readonly conflicts: readonly MobileWorkOrderActionResult[];
  readonly already_applied: readonly MobileWorkOrderActionResult[];
};

const MAX_BATCH_SIZE = 50;
const syncReceipts = new Map<string, MobileWorkOrderSyncReceipt>();
// B-SAN3-16 (item 5) — a permissão de cada pedido do técnico é a mesma da tela do app: o pedido de aprovação exige
// `work_orders:update` (a Operação de Campo tem `:status` e não tem `:update`); o "não consegui iniciar" exige
// `work_orders:status` (o mesmo botão do app). Nenhuma permissão nova; o catálogo e a RBAC_MATRIX não mudam.
const APPROVAL_REQUEST_PERMISSION = "work_orders:update";
const UNABLE_TO_START_PERMISSION = "work_orders:status";
const YARD_ARRIVAL_PERMISSION = "work_orders:status";
const APPROVAL_UNAVAILABLE_MESSAGE = "Não foi possível registrar o pedido de aprovação agora. O aplicativo tenta de novo.";
const NOTICE_UNAVAILABLE_MESSAGE = "Não foi possível avisar quem despachou a OS agora. O aplicativo tenta de novo.";

export async function syncMobileWorkOrderActions(
  actor: AuthenticatedActor | undefined,
  body: unknown,
  resolveService: () => Promise<WorkOrderService> = createDefaultWorkOrderService,
  deps: MobileWorkOrderSyncDeps = {},
): Promise<MobileWorkOrderSyncResponse> {
  assertSyncActor(actor);
  const request = parseSyncRequest(body);
  const service = await resolveService();
  const resolvedDeps: ResolvedMobileWorkOrderSyncDeps = {
    approvals: deps.approvals ?? (async (unit) => unit),
    notifications: deps.notifications ?? createDefaultNotificationService,
    dispatches: deps.dispatches ?? (async () => createDefaultFieldDispatchService(await (await import("../core-saas/core-saas-runtime.js")).createCoreSaasService())),
  };
  const accepted: MobileWorkOrderActionResult[] = [];
  const rejected: MobileWorkOrderActionResult[] = [];
  const conflicts: MobileWorkOrderActionResult[] = [];
  const alreadyApplied: MobileWorkOrderActionResult[] = [];

  for (const action of request.actions) {
    const fingerprint = fingerprintAction(action);
    const receiptKey = buildReceiptKey(actor, action.client_action_id);
    const existingReceipt = syncReceipts.get(receiptKey);

    if (existingReceipt && action.type !== "field_dispatch.status_change" && mayReplayCachedAction(actor, action.type)) {
      if (existingReceipt.fingerprint !== fingerprint) {
        conflicts.push(buildIdempotencyConflict(action, existingReceipt.result));
        continue;
      }

      // A criação de OS segue para o recibo do banco, que confere se a pessoa ainda enxerga a OS antes de devolvê-la.
      if (action.type !== WORK_ORDER_CREATE_ACTION_TYPE) {
        alreadyApplied.push({
          ...existingReceipt.result,
          status: "already_applied",
        });
        continue;
      }
    }

    const result = await processAction(service, actor, action, resolvedDeps);

    if (result.status === "accepted") {
      if (action.type !== "field_dispatch.status_change") syncReceipts.set(receiptKey, {
        fingerprint,
        result,
      });
      accepted.push(result);
      continue;
    }

    if (result.status === "conflict") {
      conflicts.push(result);
      continue;
    }

    if (result.status === "already_applied") {
      alreadyApplied.push(result);
      continue;
    }

    rejected.push(result);
  }

  return {
    contract: {
      name: "mobile_work_order_actions_sync",
      version: "2026-11-14.b-san3-16",
      status: "implemented",
    },
    client_batch_id: request.client_batch_id,
    tenant_id: actor.tenantId,
    server_time: new Date().toISOString(),
    summary: {
      received: request.actions.length,
      accepted: accepted.length,
      rejected: rejected.length,
      conflicts: conflicts.length,
      already_applied: alreadyApplied.length,
    },
    accepted,
    rejected,
    conflicts,
    already_applied: alreadyApplied,
  };
}

export function resetMobileWorkOrderSyncRuntimeForTests(): void {
  syncReceipts.clear();
}

function assertSyncActor(actor: AuthenticatedActor | undefined): asserts actor is AuthenticatedActor {
  if (!actor?.tenantId) {
    throw routeError(403, "FORBIDDEN", "tenant_required", "Tenant context is required.");
  }

  if (!actor.userId || actor.userId === "anonymous") {
    throw routeError(403, "FORBIDDEN", "user_required", "User context is required.");
  }

  if (actor.roles.length === 0) {
    throw routeError(403, "FORBIDDEN", "role_required", "Role is required.");
  }

  if (!hasAnyPermission(actor, ["work_orders:create", "work_orders:status", "work_orders:assign", "field_dispatch:update"])) {
    throw routeError(
      403,
      "FORBIDDEN",
      "permission_required",
      "One of these permissions is required: work_orders:create, work_orders:status, work_orders:assign, field_dispatch:update.",
    );
  }
}

// O envelope também aceita apenas permissão de despacho. Nunca devolva o estado de um recibo de OS
// antes de confirmar que a permissão da própria ação continua vigente. A pré-entrada tem guardas e
// escopo próprios no serviço e deve passar por ele novamente, não pelo cache do processo.
function mayReplayCachedAction(actor: AuthenticatedActor, type: string): boolean {
  if (type === WORK_ORDER_CREATE_ACTION_TYPE) return actor.permissions.includes("work_orders:create");
  if (type === "work_order.assign") return actor.permissions.includes("work_orders:assign");
  if (type === "work_order.approval_request") return actor.permissions.includes(APPROVAL_REQUEST_PERMISSION);
  if (type === "work_order.yard_arrival") return actor.permissions.includes(YARD_ARRIVAL_PERMISSION);
  if (type === "work_order.mileage" || type === "work_order.unable_to_start" || type === "work_order.status_change") {
    return actor.permissions.includes("work_orders:status");
  }
  return false;
}

function parseSyncRequest(body: unknown): {
  readonly client_batch_id: string | null;
  readonly actions: readonly MobileWorkOrderAction[];
} {
  const record = asRecord(body, "body");
  const clientBatchId = parseOptionalString(record.client_batch_id);

  if (!Array.isArray(record.actions)) {
    throw routeError(400, "BAD_REQUEST", "invalid_envelope", "actions must be an array.");
  }

  if (record.actions.length > MAX_BATCH_SIZE) {
    throw routeError(400, "BAD_REQUEST", "batch_too_large", `actions must contain at most ${MAX_BATCH_SIZE} items.`);
  }

  return {
    client_batch_id: clientBatchId,
    actions: record.actions.map(parseAction),
  };
}

function parseAction(value: unknown): MobileWorkOrderAction {
  const record = asRecord(value, "action");
  const clientActionId = parseRequiredString(record.client_action_id, "client_action_id");
  const type = parseRequiredString(record.type, "type");
  const payload = asRecord(record.payload, "payload");
  const localCreatedAt = parseOptionalString(record.local_created_at);

  if (localCreatedAt && Number.isNaN(Date.parse(localCreatedAt))) {
    throw routeError(400, "BAD_REQUEST", "invalid_action", "local_created_at must be a valid ISO date.");
  }

  return {
    client_action_id: clientActionId,
    type,
    payload,
    ...(localCreatedAt ? { local_created_at: localCreatedAt } : {}),
  };
}

async function processAction(
  service: WorkOrderService,
  actor: AuthenticatedActor,
  action: MobileWorkOrderAction,
  deps: ResolvedMobileWorkOrderSyncDeps,
): Promise<MobileWorkOrderActionResult> {
  try {
    if (action.type === "field_dispatch.status_change") {
      if (!actor.permissions.includes("field_dispatch:update")) {
        throw routeError(403, "FORBIDDEN", "permission_required", "The dispatch update permission is required.");
      }
      if (typeof action.payload.status !== "string" || !["arrived", "in_service", "completed"].includes(action.payload.status)) {
        throw routeError(400, "BAD_REQUEST", "invalid_stage", "The dispatch stage is invalid.");
      }
      const dispatchId = parseRequiredString(action.payload.dispatch_id, "dispatch_id");
      if (action.payload.status !== "completed" && (action.payload.mileage_start !== undefined || action.payload.mileage_end !== undefined)) {
        throw routeError(400, "BAD_REQUEST", "stage_mileage_not_supported", "Mileage is accepted only with completion.");
      }
      const dispatches = await deps.dispatches();
      const outcome = await dispatches.changeStageFromMobile(actor, {
        clientActionId: action.client_action_id, dispatchId,
        status: action.payload.status as "arrived" | "in_service" | "completed",
        mileageStart: action.payload.mileage_start, mileageEnd: action.payload.mileage_end,
        fingerprint: createHash("sha256").update(fingerprintAction(action)).digest("hex"),
      });
      return { client_action_id: action.client_action_id, type: action.type, status: outcome.kind, work_order_id: outcome.workOrderId };
    }

    if (action.type === WORK_ORDER_CREATE_ACTION_TYPE) {
      requireActionPermission(actor, action, "work_orders:create");
      const body = {
        yard_id: action.payload.yard_id,
        service_details: action.payload.service_details,
        title: action.payload.title,
        description: action.payload.description,
        customerName: action.payload.customer_name,
        serviceAddress: action.payload.service_address,
        priority: action.payload.priority,
        scheduledFor: action.payload.scheduled_at,
      };
      const contentHash = createHash("sha256").update(fingerprintAction(action)).digest("hex");

      return createOutcomeResult(action, await service.createFromField(actor, body, { clientActionId: action.client_action_id, contentHash }));
    }

    if (action.type === "work_order.assign") {
      requireActionPermission(actor, action, "work_orders:assign");
      const assignId = parseRequiredString(action.payload.work_order_id, "work_order_id");
      await assertExpectedTechnician(service, actor, assignId, action.payload.expected_technician_id);
      const workOrder = await service.assign(actor, assignId, {
        operatorId: action.payload.operator_id,
        userId: action.payload.user_id,
        // D1 — optional viatura/equipe carried by the mobile assign action.
        vehicleId: action.payload.vehicle_id,
        teamId: action.payload.team_id,
        message: action.payload.message,
      });

      return acceptedResult(action, workOrder);
    }

    // Ω3F-7a — o app PREENCHE a quilometragem (km) da OS pela fila offline. Exige work_orders:status (que o
    // campo tem). A CORREÇÃO da base é outro caminho (PATCH /:id/mileage) e exige a permissão dedicada
    // work_orders:mileage_correct — o técnico NÃO corrige. source="app" (decidido pelo servidor, não pelo
    // corpo). A idempotência da fila (dedup por client_action_id) já é do harness de sync (mais acima).
    if (action.type === "work_order.mileage") {
      requireActionPermission(actor, action, "work_orders:status");
      const workOrder = await service.setMileage(
        actor,
        parseRequiredString(action.payload.work_order_id, "work_order_id"),
        {
          mileage_start: action.payload.mileage_start,
          mileage_end: action.payload.mileage_end,
        },
        "app",
      );

      return acceptedResult(action, workOrder);
    }

    // B-SAN3-16 (item 5, P2) — os dois pedidos do técnico: a permissão da ação, e o resto (escopo por objeto antes do
    // corpo, repetição durável, validação, OS terminal, evento) em `recordFieldRequest`. O status da OS não muda.
    if (action.type === "work_order.approval_request") {
      requireActionPermission(actor, action, APPROVAL_REQUEST_PERMISSION);
      const outcome = await service.recordFieldRequest(
        actor,
        parseRequiredString(action.payload.work_order_id, "work_order_id"),
        "approval_request",
        action.payload,
        action.client_action_id,
        {
          openApproval: (workOrder, reason, unitApprovals) =>
            openFieldApproval(deps, actor, workOrder, action.client_action_id, reason, unitApprovals),
        },
      );

      return acceptedResult(action, outcome.workOrder);
    }

    if (action.type === "work_order.unable_to_start") {
      requireActionPermission(actor, action, UNABLE_TO_START_PERMISSION);
      const outcome = await service.recordFieldRequest(
        actor,
        parseRequiredString(action.payload.work_order_id, "work_order_id"),
        "unable_to_start",
        action.payload,
        action.client_action_id,
      );
      // P8 (P2 = B) — chamado com o evento novo E no reenvio que achou o evento: a chave do aviso é durável.
      await notifyDispatcher(deps, actor, action, outcome);

      return acceptedResult(action, outcome.workOrder);
    }

    // B-APP-PONTA-A-PONTA FP-3 (CA-3-2) — "Cheguei no pátio": evento na linha do tempo da OS, só do técnico dela e só com a
    // coleta concluída. A situação da OS não muda e ninguém é avisado.
    if (action.type === "work_order.yard_arrival") {
      requireActionPermission(actor, action, YARD_ARRIVAL_PERMISSION);
      const outcome = await service.recordFieldRequest(
        actor,
        parseRequiredString(action.payload.work_order_id, "work_order_id"),
        "yard_arrival",
        action.payload,
        action.client_action_id,
      );

      return acceptedResult(action, outcome.workOrder);
    }

    // B-LEG-M10-03b (R4.2 / G-1) — pré-entrada do guincheiro pelo app: SOMENTE este ramo exige, em modo `all`,
    // o canal `mobile:tow:access` E a liberação nominal `mobile:tow:intake`. A recusa sai POR ITEM (deste `try`),
    // nunca como middleware da rota. A checagem das DUAS chaves acontece DENTRO de `completeTowWithIntake`,
    // DEPOIS do escopo (`getForMutation`): um técnico de campo NÃO atribuído recebe `not_assigned_to_actor`
    // antes de qualquer `mobile_tow_*` (G-NEG do o6r07c), nunca um `mobile_tow_*` primeiro.
    if (action.type === TOW_INTAKE_ACTION_TYPE) {
      const outcome = await service.completeTowWithIntake(actor, action.client_action_id, action.payload);
      // B-LEG-M10-03 (G-1/R4.4) — replay durável (mesmo `client_action_id` + mesmo hash) não grava nada e cai no balde
      // `already_applied` da resposta, igual ao replay do recibo em memória. Escrita nova segue em `accepted`.
      if (outcome.status === "already_applied") {
        return {
          client_action_id: action.client_action_id,
          type: action.type,
          status: "already_applied",
          work_order_id: outcome.workOrder.id,
          server_state: toWorkOrderDto(outcome.workOrder),
        };
      }
      return acceptedResult(action, outcome.workOrder);
    }

    if (action.type !== "work_order.status_change") {
      throw routeError(400, "BAD_REQUEST", "unsupported_action_type", "type is not supported.");
    }

    requireActionPermission(actor, action, "work_orders:status");
    // B-SAN3-26 — a fila repassa a confirmação da placa e se declara `mobile_sync`: por aqui a base NÃO tem a isenção
    // da rota HTTP, e todo mundo confirma os dígitos.
    const { workOrder, status } = await service.changeStatusWithOutcome(
      actor,
      parseRequiredString(action.payload.work_order_id, "work_order_id"),
      {
        status: action.payload.status,
        message: action.payload.message,
        cancellationReason: action.payload.cancellation_reason,
        checkin_confirmation: action.payload.checkin_confirmation,
      },
      { entry: "mobile_sync" },
    );

    return { ...acceptedResult(action, workOrder), status };
  } catch (error) {
    return actionErrorResult(action, error);
  }
}

// B-SAN3-16 (Emenda 1.1 §2.3) — a identidade do pedido do técnico na fila de Aprovações: própria, determinística e
// opaca (43 caracteres), da MESMA tripla da repetição durável do evento (OS + usuário + `client_action_id`). Com ela,
// o pedido do técnico e a aprovação de conclusão da mesma OS são DUAS pendências (a fila funde por `entity_id`), e o
// reenvio cai na mesma pendência. O tipo de entidade continua `work_order` (um tipo novo quebraria a tela da web).
function fieldApprovalEntityId(workOrderId: string, userId: string, clientActionId: string): string {
  const digest = createHash("sha256")
    .update(`${workOrderId}\n${userId}\n${clientActionId}`)
    .digest("hex");
  return `pedido-app:${digest.slice(0, 32)}`;
}

// B-SAN3-16 (Emenda 1.1 §2.4) — a fila de Aprovações é chamada ANTES do evento. Item 67 (Emenda 3): a fila padrão é a
// DA UNIDADE do pedido (em banco, o mesmo `tx` da trava e do evento: ficam os dois, ou nenhum). Falha da fila → 503
// `approval_unavailable`, com mensagem fixa (o texto do erro nunca sai): o app reenvia, e a chave determinística
// devolve a pendência que já existir.
async function openFieldApproval(
  deps: ResolvedMobileWorkOrderSyncDeps,
  actor: AuthenticatedActor,
  workOrder: WorkOrder,
  clientActionId: string,
  reason: string,
  unitApprovals: Pick<ApprovalRepository, "request">,
): Promise<string> {
  try {
    const approvals = await deps.approvals(unitApprovals);
    const approval = await approvals.request({
      tenantId: actor.tenantId,
      entityType: "work_order",
      entityId: fieldApprovalEntityId(workOrder.id, actor.userId, clientActionId),
      workOrderId: workOrder.id,
      requestedByUserId: actor.userId,
      pendingReason: reason,
    });
    return approval.id;
  } catch {
    throw routeError(503, "SERVICE_UNAVAILABLE", "approval_unavailable", APPROVAL_UNAVAILABLE_MESSAGE);
  }
}

// B-SAN3-16 (P8, P2 = B) — o "não consegui iniciar" avisa no sino quem atribuiu a OS por último (o serviço de OS o
// lê na linha do tempo da própria OS, na organização do ator; nunca do corpo). Sem esse ator, fica só o registro na OS.
// A chave de repetição é durável (`tenant_id + recipient_user_id + idempotency_key`): o reenvio não duplica. A falha do
// aviso NÃO some em silêncio: a ação sai 503 `notification_unavailable`, o app reenvia, o evento não duplica (a
// repetição durável o acha) e o aviso é tentado de novo. A observação livre não vai no aviso (Q7), só o motivo da lista.
function unableToStartNoticeKey(workOrderId: string, userId: string, clientActionId: string): string {
  return `work_order_unable_to_start:${workOrderId}:${userId}:${clientActionId}`;
}

async function notifyDispatcher(
  deps: ResolvedMobileWorkOrderSyncDeps,
  actor: AuthenticatedActor,
  action: MobileWorkOrderAction,
  outcome: FieldRequestOutcome,
): Promise<void> {
  const { workOrder, dispatcherUserId, reason } = outcome;
  if (!dispatcherUserId) return;
  try {
    const notifications = await deps.notifications();
    await notifications.createNotification({
      tenantId: actor.tenantId,
      recipientUserId: dispatcherUserId,
      type: "work_order.unable_to_start",
      title: "Não foi possível iniciar a OS",
      message: `O técnico informou que não foi possível iniciar a OS ${workOrder.code}: ${reason}.`,
      severity: "warning",
      sourceType: "work_order",
      sourceId: workOrder.id,
      actionUrl: `/work-orders/${workOrder.id}`,
      idempotencyKey: unableToStartNoticeKey(workOrder.id, actor.userId, action.client_action_id),
      metadata: { workOrderId: workOrder.id, reason },
    });
  } catch {
    throw routeError(503, "SERVICE_UNAVAILABLE", "notification_unavailable", NOTICE_UNAVAILABLE_MESSAGE);
  }
}

// B-O6R-11d (CL11D-01, Q1 = A) — pré-condição DECLARADA pelo app: a ação de viatura/equipe só vale se o técnico da OS
// ainda é o que o aparelho conhecia. Sem a chave, nada muda (web, testes do 07c, apps antigos). Fail-closed: chave
// presente e diferente, `null`, vazia ou de outro tipo, ou OS sem técnico → 409, que o lote devolve em `conflicts[]`
// (`refresh_work_order_and_retry`). Só restringe: nenhum papel ganha poder, e a trava do 07c continua inteira.
// Janela declarada: entre este `get` e o `assign` (a mesma classe da trava do REST, que lê e depois escreve).
async function assertExpectedTechnician(
  service: WorkOrderService,
  actor: AuthenticatedActor,
  workOrderId: string,
  expected: unknown,
): Promise<void> {
  if (expected === undefined) return;
  const current = await service.getForMutation(actor, workOrderId);
  const technician = current.assignedUserId ?? current.assignedOperatorId ?? null;
  if (typeof expected === "string" && technician === expected) return;
  throw new WorkOrderError(
    409,
    "WORK_ORDER_TECHNICIAN_CHANGED",
    "technician_changed_since_action",
    "O técnico desta OS mudou depois do envio; confira antes de reenviar.",
  );
}

function requireActionPermission(
  actor: AuthenticatedActor,
  action: MobileWorkOrderAction,
  permission: "work_orders:create" | "work_orders:assign" | "work_orders:status" | "work_orders:update",
): void {
  if (actor.permissions.includes(permission)) {
    return;
  }

  throw routeError(403, "FORBIDDEN", "permission_required", `One of these permissions is required: ${permission}.`);
}

// B-LEG-M10-03b (R4.2 / R4.5) — a "régua" do servidor para o gesto de pré-entrada, consumida pelos testes de
// contrato (T4.1/G8): uma ação, suas chaves em modo `all`.
export const MOBILE_WORK_ORDER_ACTION_PERMISSIONS = {
  [TOW_INTAKE_ACTION_TYPE]: TOW_INTAKE_PERMISSIONS,
} as const;

function acceptedResult(
  action: MobileWorkOrderAction,
  workOrder: WorkOrder,
): MobileWorkOrderActionResult {
  return {
    client_action_id: action.client_action_id,
    type: action.type,
    status: "accepted",
    work_order_id: workOrder.id,
    server_state: toWorkOrderDto(workOrder),
  };
}

function createOutcomeResult(action: MobileWorkOrderAction, outcome: FieldCreateOutcome): MobileWorkOrderActionResult {
  const sent = { client_action_id: action.client_action_id, type: action.type };
  switch (outcome.kind) {
    case "accepted":
      return acceptedResult(action, outcome.workOrder);
    case "already_applied":
      return {
        ...sent,
        status: "already_applied",
        work_order_id: outcome.workOrderId,
        ...(outcome.workOrder ? { server_state: toWorkOrderDto(outcome.workOrder) } : {}),
      };
    case "payload_mismatch":
      return buildIdempotencyConflict(action, { ...sent, status: "accepted", work_order_id: outcome.workOrderId });
    // A chave é de outra pessoa: conflito, sem dizer qual OS é. O motivo é o que as despesas já usam.
    case "other_actor":
      return {
        ...sent,
        status: "conflict",
        conflict: {
          conflict_type: "action_owned_by_other_actor",
          local: sanitizeActionForConflict(action),
          next_action: "drop_duplicate_or_create_new_client_action_id",
        },
        error: {
          code: "MOBILE_SYNC_CONFLICT",
          reason: "action_owned_by_other_actor",
          message: "Este envio já foi usado por outra pessoa.",
        },
      };
  }
}

function actionErrorResult(
  action: MobileWorkOrderAction,
  error: unknown,
): MobileWorkOrderActionResult {
  if (isTransientDbError(error) || (isRouteLikeError(error)
    && ((error.statusCode === 409 && error.reason === "dispatch_changed_concurrently")
      || (error.statusCode === 503 && error.reason === "sync_busy")))) {
    throw routeError(503, "SERVICE_UNAVAILABLE", "sync_busy", "O sistema está ocupado. Tente de novo em instantes.");
  }
  // B-SAN3-26 (C26-02) — a recusa do check-in é CONFLITO resolvível pelo guincheiro ("Confirmar a placa de novo"),
  // nunca `rejected`: `rejected` vira `failed` no app, que reenvia a mesma recusa 5 vezes e aposenta a ação.
  if (isCheckinRefusal(error)) return refusalConflictResult(action, error, "redo_checkin");
  // B-REQUISITOS-DE-CRIACAO — falta o pátio, ou ele saiu do alcance: a OS fica no aparelho até a pessoa escolher outro. Só na
  // criação: `rejected` seria reenviado cinco vezes e aposentado.
  if (action.type === WORK_ORDER_CREATE_ACTION_TYPE && isRouteLikeError(error) &&
      (error.reason === "work_order_vehicle_flag_required" || error.reason === "plate_required")) {
    return refusalConflictResult(action, error, "inform_vehicle");
  }
  if (action.type === WORK_ORDER_CREATE_ACTION_TYPE && isYardChoiceRefusal(error)) return refusalConflictResult(action, error, "choose_work_order_yard"); // OS-PATIO-CRIA:conflito
  // B-O6R-07c-b1 (`D2-07c` = (d)) — status e km de quem JÁ FOI técnico da OS e não é mais: conflito à espera de um
  // superior (`B-O6R-07c-b2`), não recusa. Quem nunca foi técnico segue no `rejected` `not_assigned_to_actor`.
  if (isPreviouslyAssignedRefusal(error) && isRouteLikeError(error)) {
    return {
      client_action_id: action.client_action_id,
      type: action.type,
      status: "conflict",
      work_order_id: readWorkOrderId(action),
      conflict: {
        conflict_type: ASSIGNMENT_CHANGED_CONFLICT_TYPE,
        server_id: readWorkOrderId(action),
        local: sanitizeActionForConflict(action),
        next_action: ASSIGNMENT_CHANGED_NEXT_ACTION,
      },
      error: {
        code: error.code,
        reason: error.reason,
        message: error.message,
      },
    };
  }

  if (isConflictError(error)) {
    return {
      client_action_id: action.client_action_id,
      type: action.type,
      status: "conflict",
      work_order_id: readWorkOrderId(action),
      conflict: {
        conflict_type: error.reason,
        server_id: readWorkOrderId(action),
        local: sanitizeActionForConflict(action),
        next_action: "refresh_work_order_and_retry",
      },
      error: {
        code: error.code,
        reason: error.reason,
        message: error.message,
      },
    };
  }

  if (isRouteLikeError(error)) {
    return {
      client_action_id: action.client_action_id,
      type: action.type,
      status: "rejected",
      work_order_id: readWorkOrderId(action),
      error: {
        code: error.code,
        reason: error.reason,
        message: error.message,
      },
    };
  }

  const message = publicErrorMessage(error, "Unexpected error.");

  return {
    client_action_id: action.client_action_id,
    type: action.type,
    status: "rejected",
    work_order_id: readWorkOrderId(action),
    error: {
      code: "BAD_REQUEST",
      reason: "invalid_action",
      message,
    },
  };
}

function refusalConflictResult(
  action: MobileWorkOrderAction,
  error: { readonly code: string; readonly reason: string; readonly message: string },
  nextAction: string,
): MobileWorkOrderActionResult {
  return {
    client_action_id: action.client_action_id,
    type: action.type,
    status: "conflict",
    work_order_id: readWorkOrderId(action),
    conflict: {
      conflict_type: error.reason,
      server_id: readWorkOrderId(action),
      local: sanitizeActionForConflict(action),
      next_action: nextAction,
    },
    error: {
      code: error.code,
      reason: error.reason,
      message: error.message,
    },
  };
}

function buildIdempotencyConflict(
  action: MobileWorkOrderAction,
  existingResult: MobileWorkOrderActionResult,
): MobileWorkOrderActionResult {
  return {
    client_action_id: action.client_action_id,
    type: action.type,
    status: "conflict",
    work_order_id: readWorkOrderId(action),
    conflict: {
      conflict_type: "idempotency_payload_mismatch",
      server_id: existingResult.work_order_id,
      local: sanitizeActionForConflict(action),
      remote: {
        status: existingResult.status,
        type: existingResult.type,
        work_order_id: existingResult.work_order_id,
      },
      next_action: "drop_duplicate_or_create_new_client_action_id",
    },
    error: {
      code: "MOBILE_SYNC_CONFLICT",
      reason: "idempotency_payload_mismatch",
      message: "client_action_id was already applied with a different payload.",
    },
  };
}

function fingerprintAction(action: MobileWorkOrderAction): string {
  return JSON.stringify({
    type: action.type,
    payload: normalizePayload(action.payload),
  });
}

function normalizePayload(record: RawRecord): RawRecord {
  return sortRecord(
    Object.fromEntries(
      Object.entries(record)
        .filter(([key]) => !isForbiddenPayloadKey(key))
        .map(([key, value]) => [key, sanitizePayloadValue(value)]),
    ),
  );
}

function sanitizePayloadValue(value: unknown): unknown {
  if (isPlainRecord(value)) return normalizePayload(value);
  if (Array.isArray(value)) return value.map(sanitizePayloadValue);
  return value;
}

function isForbiddenPayloadKey(key: string): boolean {
  const normalized = key.toLowerCase();
  return normalized === "tenant_id"
    || normalized === "tenantid"
    || normalized === "authorization"
    || normalized === "bearer"
    || normalized === "accesstoken"
    || normalized === "refreshtoken"
    || normalized === "base64"
    || normalized === "file_data"
    || normalized === "local_path"
    || normalized === "path";
}

function sortRecord(record: RawRecord): RawRecord {
  return Object.fromEntries(
    Object.entries(record)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, value]) => [
        key,
        isPlainRecord(value) ? sortRecord(value) : value,
      ]),
  );
}

function buildReceiptKey(actor: AuthenticatedActor, clientActionId: string): string {
  return `${actor.tenantId}:${actor.userId}:${clientActionId}`;
}

function parseRequiredString(value: unknown, field: string): string {
  const normalized = typeof value === "string" ? value.trim() : "";

  if (!normalized) {
    throw routeError(400, "BAD_REQUEST", "required_field", `${field} is required.`);
  }

  return normalized;
}

function parseOptionalString(value: unknown): string | null {
  const normalized = typeof value === "string" ? value.trim() : "";

  return normalized || null;
}

function asRecord(value: unknown, field: string): RawRecord {
  if (isPlainRecord(value)) {
    return value;
  }

  throw routeError(400, "BAD_REQUEST", "invalid_envelope", `${field} must be an object.`);
}

function isPlainRecord(value: unknown): value is RawRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readWorkOrderId(action: MobileWorkOrderAction): string | undefined {
  return typeof action.payload.work_order_id === "string" ? action.payload.work_order_id : undefined;
}

function sanitizeActionForConflict(action: MobileWorkOrderAction): RawRecord {
  return {
    type: action.type,
    payload: normalizePayload(withoutCheckinConfirmation(action.payload)),
    ...(action.local_created_at ? { local_created_at: action.local_created_at } : {}),
  };
}

// B-SAN3-26 (C26R2-08) — os dígitos da placa não voltam no `conflict.local` de NENHUM conflito (transição inválida,
// troca de técnico, reenvio com outro corpo, recusa do check-in): só o que o app precisa para reconhecer a ação.
function withoutCheckinConfirmation(payload: RawRecord): RawRecord {
  return Object.fromEntries(Object.entries(payload).filter(([key]) => key !== "checkin_confirmation"));
}

function hasAnyPermission(
  actor: AuthenticatedActor,
  permissions: readonly ("work_orders:create" | "work_orders:status" | "work_orders:assign" | "field_dispatch:update")[],
): boolean {
  return permissions.some((permission) => actor.permissions.includes(permission));
}

function isConflictError(error: unknown): error is {
  readonly statusCode: number;
  readonly code: string;
  readonly reason: string;
  readonly message: string;
} {
  return isRouteLikeError(error) && error.statusCode === 409;
}

function isRouteLikeError(error: unknown): error is {
  readonly statusCode: number;
  readonly code: string;
  readonly reason: string;
  readonly message: string;
} {
  return (
    error instanceof WorkOrderError ||
    (
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      "code" in error &&
      "reason" in error &&
      "message" in error &&
      typeof error.statusCode === "number" &&
      typeof error.code === "string" &&
      typeof error.reason === "string" &&
      typeof error.message === "string"
    )
  );
}

function routeError(
  statusCode: number,
  code: string,
  reason: string,
  message: string,
) {
  return {
    statusCode,
    code,
    reason,
    message,
  };
}
