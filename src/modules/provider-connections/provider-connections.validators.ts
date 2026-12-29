type Kind = "payment" | "invoice";
type Environment = "sandbox" | "production";
type Batch = { kind: Kind; yardIds: string[]; reason: string };
export type AssignYardsInput = Batch & { connectionId: string };
export type EndAssignmentsInput = Batch & { environment: Environment };

function invalid(code: string): never {
  throw Object.assign(new Error(code), { code, status: 422 });
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function parseBatch(input: unknown, allowed: readonly string[]): Batch & { raw: Record<string, unknown> } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return invalid("invalid_input");
  const raw = input as Record<string, unknown>;
  if (Object.keys(raw).some(key => !allowed.includes(key))) return invalid("invalid_input");
  if (raw.kind !== "payment" && raw.kind !== "invoice") return invalid("invalid_kind");
  if (!Array.isArray(raw.yardIds)) return invalid("invalid_yard_ids");
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const value of raw.yardIds) {
    if (typeof value !== "string" || !uuid.test(value)) return invalid("invalid_yard_id");
    const id = value.toLowerCase();
    if (!seen.has(id)) { seen.add(id); ids.push(id); }
  }
  if (!ids.length) return invalid("empty_yards");
  if (ids.length > 200) return invalid("too_many_yards");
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
