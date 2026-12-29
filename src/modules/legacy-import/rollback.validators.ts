/**
 * DTO da volta: allowlist de campos, denylist de vazamentos (chave de storage,
 * token, path, base64, payload), sanitização de motivo e idempotência por
 * organização + rollback + ação. O `tenant_id` nunca entra no corpo/auditoria.
 */

import type { CutoverEventType } from "./cutover-events.js";

const REASON_CODE = /^[a-z0-9_]{1,64}$/;
const CLIENT_ACTION_ID = /^[a-zA-Z0-9._:-]{1,120}$/;
const OPAQUE_REF = /^[a-zA-Z0-9_-]{1,120}$/;

export const LEGACY_ROLLBACK_FORBIDDEN_FIELDS = [
  "storageKey", "path", "bucket", "token", "payload", "fiscalBody", "gatewayBody",
  "base64", "email", "tenant_id", "tenantId",
] as const;

const REASON_CODE_BY_EVENT: Partial<Record<CutoverEventType, string>> = {
  REQUESTED: "legacy_rollback_requested",
  PREOPEN_EXECUTED: "legacy_rollback_executed",
  LEGACY_REOPEN_CONFIRMED: "legacy_rollback_reopen_confirmed",
  FINALIZED: "legacy_rollback_finalized",
  WRITES_FROZEN: "legacy_rollback_writes_frozen",
};

export type RollbackReason = {
  readonly reasonCode: string;
  readonly reasonNote: string;
};

/** Sanitiza o motivo: código fechado + nota curta, sem quebra nem controle. */
export function sanitizeRollbackReason(reasonCode: unknown, reasonNote: unknown): RollbackReason {
  if (typeof reasonCode !== "string" || !REASON_CODE.test(reasonCode)) {
    throw new TypeError("legacy_rollback_invalid_reason_code");
  }
  const note = typeof reasonNote === "string" ? reasonNote.trim() : "";
  if (note.length > 500 || /[\u0000-\u001f\u007f]/.test(note)) {
    throw new TypeError("legacy_rollback_invalid_reason_note");
  }
  return { reasonCode, reasonNote: note };
}

export function validateRollbackClientActionId(value: unknown): string {
  if (typeof value !== "string" || !CLIENT_ACTION_ID.test(value)) {
    throw new TypeError("legacy_rollback_invalid_client_action_id");
  }
  return value;
}

export function validateRollbackRef(value: unknown, label: string): string {
  if (typeof value !== "string" || !OPAQUE_REF.test(value)) {
    throw new TypeError(`legacy_rollback_invalid_${label}`);
  }
  return value;
}

/** Recusa qualquer campo fora da allowlist do DTO. */
export function assertNoForbiddenRollbackField(input: Record<string, unknown>, allowed: readonly string[]): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(input)) {
    if (!allowedSet.has(key) || LEGACY_ROLLBACK_FORBIDDEN_FIELDS.includes(key as never)) {
      throw new TypeError("legacy_rollback_forbidden_field");
    }
  }
}

export function rollbackReasonCode(eventType: CutoverEventType): string {
  return REASON_CODE_BY_EVENT[eventType] ?? "legacy_rollback_event";
}