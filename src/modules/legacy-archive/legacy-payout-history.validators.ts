import type { LegacyPayoutCursor, LegacyPayoutListInput } from "./legacy-payout-history.types.js";
import { LegacyArchiveValidationError } from "./legacy-archive.validators.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIST_FIELDS = new Set(["processId", "from", "to", "status", "limit", "cursor"]);
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

function invalid(reason: string): LegacyArchiveValidationError {
  return new LegacyArchiveValidationError(reason);
}

function readText(query: Readonly<Record<string, unknown>>, field: string): string | undefined {
  const value = query[field];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") throw invalid(`${field}_invalid`);
  return value.trim();
}

function readDate(query: Readonly<Record<string, unknown>>, field: "from" | "to"): string | undefined {
  const value = readText(query, field);
  if (value === undefined) return undefined;
  if (!isCalendarDate(value)) throw invalid(`${field}_invalid`);
  return value;
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

export function parseLegacyPayoutId(value: string): string {
  if (!UUID.test(value)) throw invalid("group_id_invalid");
  return value.toLowerCase();
}

/** Campo desconhecido é recusado: a organização vem da sessão, nunca do pedido. */
export function parseLegacyPayoutListInput(query: Readonly<Record<string, unknown>>): LegacyPayoutListInput {
  if (Object.keys(query).some((field) => !LIST_FIELDS.has(field))) throw invalid("filter_unknown");
  const processId = readText(query, "processId");
  if (processId !== undefined && !UUID.test(processId)) throw invalid("processId_invalid");
  const from = readDate(query, "from");
  const to = readDate(query, "to");
  if (from && to && from > to) throw invalid("period_invalid");
  const status = readText(query, "status");
  if (status && status.length > 80) throw invalid("status_invalid");
  const limitText = readText(query, "limit");
  const limit = limitText === undefined ? DEFAULT_LIMIT : /^\d{1,3}$/.test(limitText) ? Number(limitText) : 0;
  if (limit < 1 || limit > MAX_LIMIT) throw invalid("limit_invalid");
  const cursor = readText(query, "cursor");
  return { processId: processId?.toLowerCase(), from, to, status, limit, cursor: cursor === undefined ? undefined : decodeCursor(cursor) };
}

export function encodeLegacyPayoutCursor({ date, id }: LegacyPayoutCursor): string {
  return Buffer.from(JSON.stringify([1, date, id]), "utf8").toString("base64url");
}

function decodeCursor(value: string): LegacyPayoutCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    throw invalid("cursor_invalid");
  }
  if (!Array.isArray(parsed) || parsed.length !== 3 || parsed[0] !== 1 ||
      !(parsed[1] === null || (typeof parsed[1] === "string" && /^\d{4}-\d{2}-\d{2}$/.test(parsed[1]))) ||
      typeof parsed[2] !== "string" || !UUID.test(parsed[2])) throw invalid("cursor_invalid");
  return { date: parsed[1], id: parsed[2] };
}

export function parseEmptyLegacyPayoutQuery(query: Readonly<Record<string, unknown>>): void {
  if (Object.keys(query).length > 0) throw invalid("filter_unknown");
}
