import {
  PROVIDER_CHANGE_OPERATIONS, PROVIDER_CHANGE_STATUSES,
  type ProviderChangeOperation, type ProviderChangeStatus, type ProviderChangeTarget, type ProviderCredentialKind,
} from "./provider-change-requests.repository.js";
import { containsLikelyProviderKey } from "./provider-key-text.js";

type Kind = "payment" | "invoice";
type Environment = "sandbox" | "production";
type Batch = { kind: Kind; yardIds: string[]; reason: string };
export type AssignYardsInput = Batch & { connectionId: string };
export type EndAssignmentsInput = Batch & { environment: Environment };

function invalid(code: string): never {
  throw Object.assign(new Error(code), { code, status: 422 });
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function parseYardIds(value: unknown): string[] {
  if (!Array.isArray(value)) return invalid("invalid_yard_ids");
  const ids = new Set<string>();
  for (const id of value) {
    if (typeof id !== "string" || !uuid.test(id)) return invalid("invalid_yard_id");
    ids.add(id.toLowerCase());
  }
  if (!ids.size) return invalid("empty_yards");
  if (ids.size > 200) return invalid("too_many_yards");
  return [...ids];
}

function parseBatch(input: unknown, allowed: readonly string[]): Batch & { raw: Record<string, unknown> } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return invalid("invalid_input");
  const raw = input as Record<string, unknown>;
  if (Object.keys(raw).some(key => !allowed.includes(key))) return invalid("invalid_input");
  if (raw.kind !== "payment" && raw.kind !== "invoice") return invalid("invalid_kind");
  const ids = parseYardIds(raw.yardIds);
  if (typeof raw.reason !== "string" || !raw.reason.trim()) return invalid("invalid_reason");
  return { kind: raw.kind, yardIds: ids, reason: raw.reason.trim(), raw };
}

export function parseAssignYards(input: unknown): AssignYardsInput {
  const { raw, ...batch } = parseBatch(input, ["kind", "connectionId", "yardIds", "reason"]);
  if (typeof raw.connectionId !== "string" || !uuid.test(raw.connectionId)) return invalid("invalid_connection_id");
  return { ...batch, connectionId: raw.connectionId.toLowerCase() };
}

export function parseEndAssignments(input: unknown): EndAssignmentsInput {
  const { raw, ...batch } = parseBatch(input, ["kind", "environment", "yardIds", "reason"]);
  if (raw.environment !== "sandbox" && raw.environment !== "production") return invalid("invalid_environment");
  return { ...batch, environment: raw.environment };
}

export function parseAssignmentContext(query: Record<string, unknown>): { kind: Kind; environment: Environment } {
  const { kind, environment } = query;
  if (kind !== "payment" && kind !== "invoice") return invalid("invalid_kind");
  if (environment !== "sandbox" && environment !== "production") return invalid("invalid_environment");
  return { kind, environment };
}

export interface ProviderChangeInput {
  readonly change: ProviderChangeTarget;
  readonly clientActionId: string;
  readonly reason: string;
  /** O valor novo da credencial, como veio. Só existe em `rotate_credential` e nunca entra no resumo do pedido. */
  readonly value: unknown;
}

function isOperation(value: unknown): value is ProviderChangeOperation {
  return (PROVIDER_CHANGE_OPERATIONS as readonly unknown[]).includes(value);
}

/** Motivo de 10 a 500 caracteres, contados como o banco conta, sem chave de provedor no texto. */
export function parseChangeReason(value: unknown): string {
  const reason = typeof value === "string" ? value.trim() : "";
  const length = [...reason].length;
  if (length < 10 || length > 500 || reason.includes("\u0000") || containsLikelyProviderKey(reason)) return invalid("invalid_reason");
  return reason;
}

export function parseProviderChange(input: unknown): ProviderChangeInput {
  const raw = (input && typeof input === "object" && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  if (typeof raw.clientActionId !== "string" || !uuid.test(raw.clientActionId)) return invalid("client_action_id_required");
  const { operation } = raw;
  if (!isOperation(operation)) return invalid("invalid_operation");
  const reason = parseChangeReason(raw.reason);

  let connectionId: string | null = null;
  if (operation !== "end_assignments") {
    if (typeof raw.connectionId !== "string" || !uuid.test(raw.connectionId)) {
      throw Object.assign(new Error("connection_not_found"), { code: "connection_not_found", status: 404 });
    }
    connectionId = raw.connectionId.toLowerCase();
  }
  const yardIds = operation === "assign_yards" || operation === "end_assignments" ? parseYardIds(raw.yardIds).sort() : [];
  let credentialKind: ProviderCredentialKind | null = null;
  if (operation === "rotate_credential") {
    if (raw.credentialKind !== "api_token" && raw.credentialKind !== "webhook_secret") return invalid("invalid_credential");
    credentialKind = raw.credentialKind;
  }
  return {
    change: { operation, connectionId, yardIds, credentialKind },
    clientActionId: raw.clientActionId.toLowerCase(),
    reason,
    value: operation === "rotate_credential" ? raw.value : undefined,
  };
}

export function parseChangeStatus(value: unknown): ProviderChangeStatus | null {
  if (value === undefined) return null;
  const status = PROVIDER_CHANGE_STATUSES.find(known => known === value);
  return status ?? invalid("invalid_status");
}
