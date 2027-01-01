import { apiRequest } from "./client";

type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : undefined;

/** Reúne páginas HTTP antes da adaptação. Falha posterior invalida a consulta inteira. */
export async function readAllApiPages<T = unknown>(path: string, options: Parameters<typeof apiRequest>[1] = {}): Promise<T> {
  const [pathname, search = ""] = path.split("?");
  const query = new URLSearchParams(search);
  query.set("limit", "100");
  const items: unknown[] = [];
  const seen = new Set<string>();
  let first: RecordValue | undefined;
  let offset = 0;
  for (;;) {
    query.set("offset", String(offset));
    const raw = await apiRequest<unknown>(`${pathname}?${query}`, options);
    const root = record(raw);
    const nested = record(root?.data);
    const container = nested ?? root;
    const key = Array.isArray(root?.data) ? "data" : "items";
    const rows = key === "data" ? root?.data : container?.items;
    if (!root || !Array.isArray(rows)) throw new Error("invalid_list_response");
    first ??= root;
    const pagination = record(container?.pagination) ?? record(root.pagination);
    const total = pagination?.total;
    // A API também tem listas sem total: nelas uma página curta encerra a leitura.
    if (total !== undefined && (!Number.isSafeInteger(total) || (total as number) < 0)) throw new Error("invalid_list_total");
    for (const row of rows) {
      const value = record(row);
      const id = value?.id ?? value?.period;
      if (typeof id === "string") {
        if (seen.has(id)) throw new Error("unstable_list_pagination");
        seen.add(id);
      }
      items.push(row);
    }
    offset += rows.length;
    if (rows.length === 0 && typeof total === "number" && offset < total) throw new Error("incomplete_list_response");
    const pageLimit = typeof pagination?.limit === "number" && pagination.limit > 0 ? pagination.limit : 100;
    if (typeof total === "number" ? offset >= total : rows.length < pageLimit) {
      const mergedPagination = { ...pagination, limit: items.length, offset: 0, total: typeof total === "number" ? total : items.length };
      if (key === "data") return { ...first, data: items, pagination: mergedPagination } as T;
      if (nested) return { ...first, data: { ...record(first.data), items, pagination: mergedPagination } } as T;
      return { ...first, items, pagination: mergedPagination } as T;
    }
  }
}
