import type {
  ReferenceDocumentData,
  ReferenceDocumentFilters,
  ReferenceDocumentItem,
  ReferenceDocumentPagination,
} from "./reference-document.types";

// A listagem de manuais vem SEM envelope `data` ({ items, pagination } direto — o corpo de
// `toReferenceDocumentListDto`). A leitura de um item vem com `data` e é desembrulhada antes.
export function adaptReferenceDocumentListResponse(
  response: unknown,
  source: ReferenceDocumentData["source"] = "api",
  fallbackReason?: string,
): ReferenceDocumentData {
  const payload = readRecord(response);
  const itemsSource = Array.isArray(response) ? response : readArray(payload?.items);
  const items = (itemsSource ?? []).map(adaptReferenceDocument).filter((item): item is ReferenceDocumentItem => Boolean(item));

  return {
    items,
    pagination: adaptPagination(payload, items.length),
    source,
    fallbackReason,
  };
}

export function filterReferenceDocuments(
  items: readonly ReferenceDocumentItem[],
  filters: { search: string; isActive: ReferenceDocumentFilters["isActive"] },
): ReferenceDocumentItem[] {
  const search = normalize(filters.search);

  return items.filter((item) => {
    if (filters.isActive === "active" && !item.isActive) return false;
    if (filters.isActive === "inactive" && item.isActive) return false;
    if (!search) return true;

    return [item.title, item.version].some((value) => normalize(value).includes(search));
  });
}

export function getReferenceDocumentStatusLabel(isActive: boolean): string {
  return isActive ? "Ativo" : "Inativo";
}

export function getReferenceDocumentStatusTone(isActive: boolean) {
  return isActive ? ("success" as const) : ("default" as const);
}

export function getReferenceDocumentScopeLabel(isGlobal: boolean): string {
  return isGlobal ? "Todas as organizações" : "Esta organização";
}

export function formatReferenceDocumentDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";

  return new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
}

function adaptReferenceDocument(input: unknown): ReferenceDocumentItem | null {
  const item = readRecord(input);
  if (!item) return null;

  const id = readString(item, ["id"]);
  const title = readString(item, ["title"]);
  if (!id || !title) return null;

  return {
    id,
    title,
    version: readString(item, ["version"]) ?? "",
    documentDate: readNullableString(item, ["documentDate", "document_date"]),
    archiveRef: readString(item, ["archiveRef", "archive_ref"]) ?? "",
    isGlobal: readBoolean(item, ["isGlobal", "is_global"]) ?? false,
    isActive: readBoolean(item, ["isActive", "is_active"]) ?? true,
    createdAt: readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
    updatedAt: readString(item, ["updatedAt", "updated_at"]) ?? new Date().toISOString(),
  };
}

function adaptPagination(payload: Record<string, unknown> | undefined, fallbackTotal: number): ReferenceDocumentPagination {
  const pagination = readRecord(payload?.pagination);
  return {
    limit: readNumber(pagination, ["limit"]) ?? 20,
    offset: readNumber(pagination, ["offset"]) ?? 0,
    total: readNumber(pagination, ["total"]) ?? fallbackTotal,
  };
}

function readArray(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function readString(input: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function readNullableString(input: Record<string, unknown>, keys: readonly string[]): string | null {
  return readString(input, keys) ?? null;
}

function readNumber(input: Record<string, unknown> | undefined, keys: readonly string[]): number | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function readBoolean(input: Record<string, unknown>, keys: readonly string[]): boolean | undefined {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "boolean") return value;
    if (value === "true") return true;
    if (value === "false") return false;
  }
  return undefined;
}

function normalize(value: string): string {
  return value.trim().toLowerCase();
}
