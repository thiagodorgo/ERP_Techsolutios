import { OPEN_PROCESS_STATUSES, type ImpoundStatus } from "../impound/impound.types.js";
import { ReleaseError, type ReleaseKind } from "./release.types.js";
import { parseRequiredUuid } from "./release.validators.js";

type RawRecord = Record<string, unknown>;

export const UNDO_REASON_MIN_LETTERS = 3;
export const UNDO_REASON_MAX = 500;

export type UndoApprovalRequest = {
  readonly reason: string;
  readonly clientActionId: string;
  readonly approvedAt: Date;
};

// Regra única de quem pode desfazer, usada pela gravação e pela leitura da tela. Quem autorizou desfaz o próprio
// ato com release:approve; outra pessoa precisa da chave de estorno (release:revert) e da transição de custódia.
export function mayUndoApproval(input: { approvedBy?: string; actorId: string; permissions: readonly string[] }): boolean {
  if (input.approvedBy === input.actorId && input.permissions.includes("release:approve")) return true; // AUTHOR_UNDOES_OWN_ACT
  return input.permissions.includes("release:revert") && input.permissions.includes("impound:transition"); // REVERT_KEY_UNDOES_ANY
}

// O veículo ainda está no pátio? A definitiva anda enquanto a liberação está em andamento; o reparo, enquanto o
// processo continua em custódia ativa (depois da saída para reparo a liberação segue AUTHORIZED, mas o veículo saiu).
export function isVehicleInYard(kind: ReleaseKind, status: ImpoundStatus): boolean {
  return (kind === "STANDARD" && status === "RELEASE_IN_PROGRESS") || (kind === "FOR_REPAIR" && status === "ACTIVE_CUSTODY");
}

/** Bloqueio judicial, anulado ou outra etapa: o veículo não saiu, mas a liberação também não está em andamento. */
export function isReleaseHalted(kind: ReleaseKind, status: ImpoundStatus): boolean {
  if (isVehicleInYard(kind, status) || status === "RELEASED_FOR_REPAIR") return false;
  return status === "CANCELLED" || OPEN_PROCESS_STATUSES.has(status);
}

export function parseUndoApproval(body: RawRecord): UndoApprovalRequest {
  const reason = parseUndoReason(body.reason);
  const clientActionId = parseRequiredUuid(body.client_action_id ?? body.clientActionId, "clientActionId");
  const raw = body.approved_at ?? body.approvedAt;
  const approvedAt = new Date(typeof raw === "string" ? raw : NaN);
  if (Number.isNaN(approvedAt.getTime())) {
    throw new ReleaseError(400, "RELEASE_INVALID", "invalid_approved_at", "approved_at must be a valid date of the authorization being viewed.");
  }
  return { reason, clientActionId, approvedAt };
}

// Motivo de desfazer: obrigatório, no máximo 500 caracteres e ao menos 3 letras. Fora disso conta como não escrito.
function parseUndoReason(value: unknown): string {
  const reason = typeof value === "string" ? value.trim() : "";
  const letters = reason.match(/\p{L}/gu)?.length ?? 0;
  if (letters < UNDO_REASON_MIN_LETTERS || reason.length > UNDO_REASON_MAX) {
    throw new ReleaseError(400, "RELEASE_INVALID", "undo_reason_invalid", "The undo reason must have at least 3 letters and at most 500 characters.");
  }
  return reason;
}

export function vehicleAlreadyLeft(): ReleaseError {
  return new ReleaseError(409, "RELEASE_CONFLICT", "vehicle_already_left", "The vehicle has already left the yard.");
}

export function approvedInPortal(): ReleaseError {
  return new ReleaseError(409, "RELEASE_CONFLICT", "release_approved_in_portal", "A release approved in the authority portal cannot be undone from the console.");
}

export function approvalChanged(): ReleaseError {
  return new ReleaseError(409, "RELEASE_CONFLICT", "release_approval_changed", "The release was authorized again; reload and retry.");
}

export function undoNotAllowed(): ReleaseError {
  return new ReleaseError(403, "RELEASE_FORBIDDEN", "release_undo_not_allowed", "You cannot undo this authorization.");
}

export function releaseNotActive(): ReleaseError {
  return new ReleaseError(409, "RELEASE_CONFLICT", "release_not_active", "The release is no longer in progress.");
}

export function authorityMissing(): ReleaseError {
  return new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_authority_missing", "The release authorization must be registered before it can be undone.");
}

export function undoClientActionPayloadMismatch(): ReleaseError {
  return new ReleaseError(409, "RELEASE_CONFLICT", "undo_client_action_payload_mismatch", "The client action was already used with different data.");
}