import type { FinancialCategoryKind, HistoryCategoriesData, HistoryCategory } from "./financial-categories.types";

// B-LEG-M12-08H — adapter da lista fechada. Allowlist ESTRITA: item sem id/name/tipo/situação/bandeira de
// global não vira opção (T-23). A ausência de opção nunca se transforma em "catálogo vazio" fabricado.

type RecordLike = Record<string, unknown>;

function asRecord(value: unknown): RecordLike | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as RecordLike) : undefined;
}

function str(record: RecordLike | undefined, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = record?.[key];
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return undefined;
}

function bool(record: RecordLike | undefined, keys: readonly string[]): boolean | undefined {
  for (const key of keys) {
    const value = record?.[key];
    if (typeof value === "boolean") return value;
  }
  return undefined;
}

function adaptHistoryCategory(input: unknown): HistoryCategory | null {
  const item = asRecord(input);
  const id = str(item, ["id"]);
  const name = str(item, ["name"]);
  const kind = str(item, ["kind"]);
  if (!id || !name || (kind !== "ORIGEM" && kind !== "HISTORICO")) return null;
  const isActive = bool(item, ["isActive", "is_active"]);
  const isGlobal = bool(item, ["isGlobal", "is_global"]);
  if (isActive === undefined || isGlobal === undefined) return null;
  return { id, kind: kind as FinancialCategoryKind, name, isActive, isGlobal };
}

function unwrap(payload: unknown): RecordLike | undefined {
  const root = asRecord(payload);
  return asRecord(root?.data) ?? root;
}

function paginationOf(root: RecordLike | undefined): { readonly limit: number; readonly offset: number; readonly total: number } {
  const nested = asRecord(root?.pagination) ?? asRecord(root?.data);
  const num = (record: RecordLike | undefined, keys: readonly string[]): number | undefined => {
    for (const key of keys) {
      const value = record?.[key];
      if (typeof value === "number" && Number.isFinite(value)) return value;
    }
    return undefined;
  };
  return {
    limit: num(nested, ["limit"]) ?? 0,
    offset: num(nested, ["offset"]) ?? 0,
    total: num(nested, ["total"]) ?? 0,
  };
}

export function adaptHistoryCategoriesResponse(payload: unknown, source: "api" | "mock" | "fallback"): HistoryCategoriesData {
  const root = asRecord(payload);
  const nested = asRecord(root?.data);
  const raw = Array.isArray(root?.items) ? root.items : Array.isArray(nested?.items) ? nested.items : Array.isArray(root?.data) ? root.data : [];
  const items = (raw as unknown[]).map(adaptHistoryCategory).filter((item): item is HistoryCategory => item !== null);
  const pagination = paginationOf(root);
  return { items, pagination: { limit: pagination.limit || items.length, offset: pagination.offset, total: pagination.total || items.length }, source };
}