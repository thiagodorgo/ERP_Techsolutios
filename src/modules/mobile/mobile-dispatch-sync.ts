import { createHash } from "node:crypto";

import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import type { FieldDispatchService } from "../field-dispatch/field-dispatch.service.js";
import {
  FIELD_DISPATCH_SYNC_RECEIPT_KEYS,
  FieldDispatchError,
  type FieldDispatch,
  type FieldDispatchStatus,
} from "../field-dispatch/field-dispatch.types.js";
import {
  ASSIGNMENT_CHANGED_CONFLICT_TYPE,
  ASSIGNMENT_CHANGED_NEXT_ACTION,
  WorkOrderError,
} from "../work-orders/work-order.types.js";

// B-APP-ACEITE-DESPACHO — o técnico aceita ou recusa, pelo app, a OS que a central lhe enviou (o despacho).
//
// A decisão nasce offline na fila do aparelho (`client_action_id` UUID) e chega por este lote. O ator e a organização
// vêm SEMPRE da sessão (claims); o payload é allowlist fechada e não carrega organização, usuário, status final
// arbitrário nem token. Cada item devolve um desfecho:
//   - `applied`         a transição e o evento (com o recibo interno) foram gravados numa transação só;
//   - `already_applied` o mesmo ator já enviou a MESMA ação (organização + ator + `client_action_id` + mesmo payload);
//   - `conflict`        não aplicada e não adianta reenviar (`retriable: false`): o despacho mudou de técnico, de status
//                       ou de OS (`assignment_changed_pending_review`), ou o mesmo id veio com outro payload;
//   - `rejected`        o pedido é inválido ou não é do ator; nada gravado;
//   - `retryable`       falha temporária do servidor; nada gravado, o app reenvia depois.
//
// A semântica de quem não é o técnico segue a do `mobile-checklist-sync.ts::actionErrorResult` (errata E1 da crítica
// `crit-aceite-qcd-1950`): quem JÁ FOI o técnico do despacho recebe conflito; quem nunca foi, `rejected`
// `not_assigned_to_actor` sem saber de quem é; outra organização ou id inexistente, `rejected` `dispatch_not_found`.
// Nunca o 403 cru do `assertDispatchMutationScope`.

export const FIELD_DISPATCH_DECISION_ACTION_TYPE = "field_dispatch_decision";

// Decisão do dono de 15/12 (P-01, `decisoes-dono.md:1741`): recusar exige motivo, reutiliza `failed` com o código
// canônico e texto de 1 a 500 caracteres depois do trim. A ÚNICA fonte dos quatro predicados da recusa.
const DISPATCH_DECLINE_RULE = {
  status: "failed",
  reasonCode: "dispatch_declined_by_technician",
  reasonTextRequired: true,
  reasonTextMaxLength: 500,
} as const;

// P-04: aceitar grava SÓ `accepted`; "a caminho" é outro toque, noutra via.
const DISPATCH_ACCEPT_RULE = { status: "accepted" } as const;

// Os status em que o técnico ainda decide (o app só mostra o cartão do despacho nestes).
const DECIDABLE_STATUSES: ReadonlySet<FieldDispatchStatus> = new Set<FieldDispatchStatus>(["assigned", "reassigned"]);
const PAYLOAD_KEYS: ReadonlySet<string> = new Set(["dispatch_id", "decision", "reason_code", "reason_text", "expected_status"]);
const MAX_BATCH_SIZE = 50;
const MAX_CLIENT_ACTION_ID_LENGTH = 128;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Caractere de controle no motivo: o Postgres recusa o NUL em `text`/`jsonb`, e nenhum motivo legítimo precisa deles.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

export const MOBILE_DISPATCH_SYNC_CONTRACT = {
  name: "mobile_dispatch_actions_sync",
  version: "2026-12-18.b-app-aceite-despacho",
} as const;

type RawRecord = Record<string, unknown>;
type Decision = "accept" | "decline";
type Outcome = "applied" | "already_applied" | "conflict" | "rejected" | "retryable";

type NormalizedDecision = {
  readonly dispatchId: string;
  readonly decision: Decision;
  readonly expectedStatus: FieldDispatchStatus;
  readonly reasonCode: string | null;
  readonly reasonText: string | null;
};

type DispatchSummaryDto = {
  readonly id: string;
  readonly work_order_id: string;
  readonly status: FieldDispatchStatus;
  readonly accepted_at: string | null;
  readonly failed_at: string | null;
  readonly updated_at: string;
};

export type MobileDispatchActionResult = {
  readonly client_action_id: string;
  readonly type: string;
  readonly status: Outcome;
  readonly dispatch?: DispatchSummaryDto;
  readonly error?: { readonly code: string; readonly reason: string; readonly message: string };
  readonly conflict?: { readonly conflict_type: string; readonly next_action: string; readonly retriable: boolean };
};

export type MobileDispatchSyncResponse = {
  readonly contract: typeof MOBILE_DISPATCH_SYNC_CONTRACT;
  readonly client_batch_id: string | null;
  readonly server_time: string;
  readonly summary: {
    readonly received: number;
    readonly applied: number;
    readonly already_applied: number;
    readonly conflicts: number;
    readonly rejected: number;
    readonly retryable: number;
  };
  readonly results: readonly MobileDispatchActionResult[];
};

class DispatchActionInvalid extends Error {
  constructor(
    readonly reason: string,
    message: string,
  ) {
    super(message);
  }
}

export async function syncMobileDispatchActions(
  actor: AuthenticatedActor | undefined,
  body: unknown,
  service: FieldDispatchService,
): Promise<MobileDispatchSyncResponse> {
  if (!actor?.tenantId || !actor.userId) {
    throw { statusCode: 403, code: "FORBIDDEN", reason: "tenant_required", message: "An active organization is required." };
  }
  const request = isRecord(body) ? body : {};
  const actions = request.actions;
  if (!Array.isArray(actions) || actions.length === 0) {
    throw { statusCode: 400, code: "BAD_REQUEST", reason: "actions_required", message: "actions must be a non-empty array." };
  }
  if (actions.length > MAX_BATCH_SIZE) {
    throw { statusCode: 400, code: "BAD_REQUEST", reason: "batch_too_large", message: `At most ${MAX_BATCH_SIZE} actions per batch.` };
  }

  const dispatchActor = { tenantId: actor.tenantId, userId: actor.userId, roles: actor.roles, permissions: actor.permissions };
  const results: MobileDispatchActionResult[] = [];
  for (const raw of actions) {
    results.push(await processAction(dispatchActor, raw, service));
  }

  const count = (status: Outcome) => results.filter((result) => result.status === status).length;
  return {
    contract: MOBILE_DISPATCH_SYNC_CONTRACT,
    client_batch_id: typeof request.client_batch_id === "string" ? request.client_batch_id.slice(0, MAX_CLIENT_ACTION_ID_LENGTH) : null,
    server_time: new Date().toISOString(),
    summary: {
      received: results.length,
      applied: count("applied"),
      already_applied: count("already_applied"),
      conflicts: count("conflict"),
      rejected: count("rejected"),
      retryable: count("retryable"),
    },
    results,
  };
}

async function processAction(
  actor: Parameters<FieldDispatchService["decideAsTechnician"]>[0],
  raw: unknown,
  service: FieldDispatchService,
): Promise<MobileDispatchActionResult> {
  const action = isRecord(raw) ? raw : {};
  const clientActionId = typeof action.client_action_id === "string" ? action.client_action_id.trim() : "";
  const type = typeof action.type === "string" ? action.type : "";
  if (!clientActionId || clientActionId.length > MAX_CLIENT_ACTION_ID_LENGTH) {
    return rejected(clientActionId, type, "client_action_id_required", "client_action_id is required.");
  }
  if (type !== FIELD_DISPATCH_DECISION_ACTION_TYPE) {
    return rejected(clientActionId, type, "unsupported_action_type", "This action type is not accepted here.");
  }

  let decision: NormalizedDecision;
  try {
    decision = normalizeDecision(action.payload);
  } catch (error) {
    if (error instanceof DispatchActionInvalid) return rejected(clientActionId, type, error.reason, error.message);
    throw error;
  }
  const fingerprint = fingerprintOf(decision);

  try {
    const receipt = await replayFromReceipt(actor, service, clientActionId, type, fingerprint);
    if (receipt) return receipt;

    const outcome = await service.decideAsTechnician(actor, {
      dispatchId: decision.dispatchId,
      expectedStatus: decision.expectedStatus,
      nextStatus: decision.decision === "accept" ? DISPATCH_ACCEPT_RULE.status : DISPATCH_DECLINE_RULE.status,
      reason: decision.reasonText ?? undefined,
      message: decision.decision === "accept" ? "OS aceita pelo técnico no app." : "OS recusada pelo técnico no app.",
      eventMetadata: {
        ...(decision.decision === "decline" ? { reason_code: decision.reasonCode, reason_text: decision.reasonText } : {}),
        [FIELD_DISPATCH_SYNC_RECEIPT_KEYS.clientActionId]: clientActionId,
        [FIELD_DISPATCH_SYNC_RECEIPT_KEYS.actorUserId]: actor.userId,
        [FIELD_DISPATCH_SYNC_RECEIPT_KEYS.payloadFingerprint]: fingerprint,
      },
    });

    switch (outcome.kind) {
      case "applied":
        if (outcome.changed === false) {
          const raced = await replayFromReceipt(actor, service, clientActionId, type, fingerprint);
          if (raced) return raced;
        }
        return { client_action_id: clientActionId, type, status: "applied", dispatch: toSummary(outcome.dispatch) };
      case "not_found":
        return rejected(clientActionId, type, "dispatch_not_found", "Dispatch was not found.");
      case "not_assigned":
        return outcome.wasPreviouslyAssigned
          ? // Mesmo contrato dos outros lotes (D2-07c): o ex-técnico recebe conflito com reason `not_assigned_to_actor`.
            assignmentChanged(clientActionId, type, "not_assigned_to_actor")
          : rejected(clientActionId, type, "not_assigned_to_actor", "This dispatch is not assigned to you.");
      case "changed": {
        // A corrida da MESMA ação (dois envios simultâneos): o perdedor do CAS acha o recibo do vencedor.
        const raced = await replayFromReceipt(actor, service, clientActionId, type, fingerprint);
        return raced ?? assignmentChanged(clientActionId, type);
      }
    }
  } catch (error) {
    if (error instanceof WorkOrderError && error.statusCode === 409
      && (error.reason === ASSIGNMENT_CHANGED_CONFLICT_TYPE || error.reason === "invalid_status_transition")) {
      return assignmentChanged(clientActionId, type);
    }
    if (error instanceof FieldDispatchError && error.statusCode < 500) {
      if (error.statusCode === 404) return rejected(clientActionId, type, "dispatch_not_found", "Dispatch was not found.");
      return assignmentChanged(clientActionId, type);
    }
    return {
      client_action_id: clientActionId,
      type,
      status: "retryable",
      error: { code: "SERVICE_UNAVAILABLE", reason: "temporarily_unavailable", message: "The decision was not recorded; try again later." },
    };
  }
}

async function replayFromReceipt(
  actor: Parameters<FieldDispatchService["decideAsTechnician"]>[0],
  service: FieldDispatchService,
  clientActionId: string,
  type: string,
  fingerprint: string,
): Promise<MobileDispatchActionResult | undefined> {
  const found = await service.findTechnicianDecisionReceipt(actor, clientActionId);
  if (!found) return undefined;
  if (found.event.metadata[FIELD_DISPATCH_SYNC_RECEIPT_KEYS.payloadFingerprint] !== fingerprint) {
    return {
      client_action_id: clientActionId,
      type,
      status: "conflict",
      error: { code: "MOBILE_SYNC_CONFLICT", reason: "idempotency_payload_mismatch", message: "This action id was already used with another payload." },
      conflict: { conflict_type: "idempotency_payload_mismatch", next_action: "drop_duplicate_or_create_new_client_action_id", retriable: false },
    };
  }
  return {
    client_action_id: clientActionId,
    type,
    status: "already_applied",
    ...(found.dispatch && found.dispatch.operatorUserId === actor.userId ? { dispatch: toSummary(found.dispatch) } : {}),
  };
}

function normalizeDecision(payload: unknown): NormalizedDecision {
  if (!isRecord(payload)) throw new DispatchActionInvalid("invalid_payload", "payload must be an object.");
  for (const key of Object.keys(payload)) {
    if (!PAYLOAD_KEYS.has(key)) throw new DispatchActionInvalid("invalid_payload", "payload has a field that is not accepted.");
  }
  const dispatchId = typeof payload.dispatch_id === "string" ? payload.dispatch_id.trim() : "";
  if (!UUID.test(dispatchId)) throw new DispatchActionInvalid("invalid_dispatch_id", "dispatch_id must be a UUID.");
  const expected = typeof payload.expected_status === "string" ? payload.expected_status.trim() : "";
  if (!DECIDABLE_STATUSES.has(expected as FieldDispatchStatus)) {
    throw new DispatchActionInvalid("invalid_expected_status", "expected_status must be assigned or reassigned.");
  }
  const expectedStatus = expected as FieldDispatchStatus;

  if (payload.decision === "accept") {
    if (payload.reason_code !== undefined || payload.reason_text !== undefined) {
      throw new DispatchActionInvalid("invalid_payload", "An accept carries no reason.");
    }
    return { dispatchId, decision: "accept", expectedStatus, reasonCode: null, reasonText: null };
  }
  if (payload.decision !== "decline") throw new DispatchActionInvalid("invalid_decision", "decision must be accept or decline.");

  if (payload.reason_code !== DISPATCH_DECLINE_RULE.reasonCode) {
    throw new DispatchActionInvalid("invalid_reason_code", "reason_code is not accepted.");
  }
  const reasonText = typeof payload.reason_text === "string" ? payload.reason_text.trim() : "";
  if (DISPATCH_DECLINE_RULE.reasonTextRequired && reasonText.length === 0) {
    throw new DispatchActionInvalid("reason_text_required", "reason_text is required to decline.");
  }
  if (reasonText.length > DISPATCH_DECLINE_RULE.reasonTextMaxLength) {
    throw new DispatchActionInvalid("reason_text_too_long", `reason_text accepts at most ${DISPATCH_DECLINE_RULE.reasonTextMaxLength} characters.`);
  }
  if (CONTROL_CHARS.test(reasonText)) throw new DispatchActionInvalid("invalid_reason_text", "reason_text has control characters.");
  return { dispatchId, decision: "decline", expectedStatus, reasonCode: DISPATCH_DECLINE_RULE.reasonCode, reasonText };
}

// Impressão digital canônica do pedido normalizado: chaves em ordem fixa, valores já normalizados.
function fingerprintOf(decision: NormalizedDecision): string {
  const canonical = JSON.stringify([
    FIELD_DISPATCH_DECISION_ACTION_TYPE,
    decision.dispatchId.toLowerCase(),
    decision.decision,
    decision.expectedStatus,
    decision.reasonCode,
    decision.reasonText,
  ]);
  return createHash("sha256").update(canonical).digest("hex");
}

function assignmentChanged(
  clientActionId: string,
  type: string,
  reason: string = ASSIGNMENT_CHANGED_CONFLICT_TYPE,
): MobileDispatchActionResult {
  return {
    client_action_id: clientActionId,
    type,
    status: "conflict",
    error: { code: "MOBILE_SYNC_CONFLICT", reason, message: "The dispatch changed before this decision arrived." },
    // Reenviar devolve o mesmo conflito: quem decide é a central, não uma nova tentativa.
    conflict: { conflict_type: ASSIGNMENT_CHANGED_CONFLICT_TYPE, next_action: ASSIGNMENT_CHANGED_NEXT_ACTION, retriable: false },
  };
}

function rejected(clientActionId: string, type: string, reason: string, message: string): MobileDispatchActionResult {
  return { client_action_id: clientActionId, type, status: "rejected", error: { code: "BAD_REQUEST", reason, message } };
}

function toSummary(dispatch: FieldDispatch): DispatchSummaryDto {
  return {
    id: dispatch.id,
    work_order_id: dispatch.workOrderId,
    status: dispatch.status,
    accepted_at: dispatch.acceptedAt?.toISOString() ?? null,
    failed_at: dispatch.failedAt?.toISOString() ?? null,
    updated_at: dispatch.updatedAt.toISOString(),
  };
}

function isRecord(value: unknown): value is RawRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
