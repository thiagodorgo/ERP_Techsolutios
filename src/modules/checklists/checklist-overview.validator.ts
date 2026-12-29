import { z } from "zod";

import { parseBusinessDate } from "../../config/business-time.js";
import { OVERVIEW_STATUSES, type OverviewCursor, type OverviewQuery } from "./checklist-overview.types.js";
import { CHECKLIST_TYPES, ChecklistError } from "./checklist.types.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const CURSOR_PATTERN = /^(\d{1,18})\.([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

/** Filtro vazio na URL (`status=`) é filtro ausente. */
const optional = <T extends z.ZodTypeAny>(schema: T) => z.preprocess((value) => (value === "" ? undefined : value), schema.optional());

const overviewQuerySchema = z.object({
  range: optional(z.enum(["today", "7d"])),
  status: optional(z.enum(OVERVIEW_STATUSES)),
  date: optional(z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((day) => !Number.isNaN(parseBusinessDate(day).getTime()))),
  type: optional(z.enum(CHECKLIST_TYPES)),
  yardId: optional(z.string().uuid()),
  // Em memória o id do usuário não é uuid; o banco compara como texto.
  technicianId: optional(z.string().trim().min(1).max(100)),
  search: optional(z.string().trim().max(100)),
  cursor: optional(z.string().max(120)),
  limit: optional(z.coerce.number().int().min(1).max(MAX_LIMIT)),
});

export function parseChecklistOverviewQuery(raw: Record<string, unknown>): OverviewQuery {
  const parsed = overviewQuerySchema.safeParse(raw);
  if (!parsed.success) throw invalidQuery(String(parsed.error.issues[0]?.path[0] ?? "query"));
  const { cursor, range, limit, search, ...filters } = parsed.data;
  return {
    ...filters,
    range: range ?? "7d",
    limit: limit ?? DEFAULT_LIMIT,
    ...(search ? { search } : {}),
    ...(cursor ? { cursor: decodeCursor(cursor) } : {}),
  };
}

export function encodeOverviewCursor(cursor: OverviewCursor): string {
  return Buffer.from(`${cursor.sortMicros}.${cursor.runId}`, "utf8").toString("base64url");
}

function decodeCursor(value: string): OverviewCursor {
  const match = CURSOR_PATTERN.exec(Buffer.from(value, "base64url").toString("utf8"));
  if (!match) throw invalidQuery("cursor");
  return { sortMicros: match[1]!, runId: match[2]! };
}

function invalidQuery(field: string): ChecklistError {
  return new ChecklistError(400, "BAD_REQUEST", `invalid_${field}`, "Confira os filtros da lista de vistorias.");
}
