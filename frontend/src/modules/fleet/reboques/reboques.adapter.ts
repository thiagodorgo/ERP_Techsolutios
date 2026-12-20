import type {
  ReboqueItem,
  ReboquesData,
  ReboquesPagination,
} from "./reboques.types";

// Adaptador REST → modelo. Mesmo padrão defensivo de suppliers.adapter: aceita a lista crua em
// array, `data.items`, `items` ou `data`, e lê cada campo pelos nomes camelCase/snake_case que o
// backend publica (`/api/v1/provider-vehicles`). Falha de leitura = item descartado, nunca lança.
export function adaptReboquesResponse(
  response: unknown,
  source: ReboquesData["source"] = "api",
  fallbackReason?: string,
): ReboquesData {
  const payload = readRecord(response);
  const dataRecord = readRecord(payload?.data);
  const itemsSource = Array.isArray(response)
    ? response
    : readArray(dataRecord?.items) ?? readArray(payload?.items) ?? readArray(payload?.data) ?? [];
  const items = itemsSource.map((item) => adaptReboque(item)).filter((item): item is ReboqueItem => Boolean(item));

  return {
    items,
    pagination: adaptPagination(payload, dataRecord, items.length),
    source,
    fallbackReason,
  };
}

export function adaptReboqueResponse(response: unknown): ReboqueItem | null {
  const payload = readRecord(response);
  return adaptReboque(readRecord(payload?.data) ?? response);
}

// Situação de cadastro (isActive) — reboque é MASCULINO ("Ativo"/"Inativo"), mesma convenção dos
// irmãos masculinos (fornecedor, cliente, serviço).
export function getReboqueStatusLabel(isActive: boolean): string {
  return isActive ? "Ativo" : "Inativo";
}

export function getReboqueStatusTone(isActive: boolean) {
  return isActive ? ("success" as const) : ("default" as const);
}

export function formatReboqueDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";

  return new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
}

function adaptReboque(input: unknown): ReboqueItem | null {
  const item = readRecord(input);
  if (!item) return null;

  const id = readString(item, ["id"]);
  const plate = readString(item, ["plate"]);
  if (!id || !plate) return null;

  return {
    id,
    plate,
    kind: readString(item, ["kind"]) ?? "",
    supplierId: readNullableString(item, ["supplierId", "supplier_id"]),
    isActive: readBoolean(item, ["isActive", "is_active"]) ?? true,
    authorizedUntil: readOptionalNullableString(item, ["authorizedUntil", "authorized_until"]),
    createdAt: readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
  };
}

function adaptPagination(
  payload: Record<string, unknown> | undefined,
  dataRecord: Record<string, unknown> | undefined,
  fallbackTotal: number,
): ReboquesPagination {
  const pagination = readRecord(dataRecord?.pagination) ?? readRecord(payload?.pagination);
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

function readOptionalNullableString(input: Record<string, unknown>, keys: readonly string[]): string | null | undefined {
  for (const key of keys) {
    if (key in input) return typeof input[key] === "string" && input[key].trim() ? input[key].trim() : null;
  }
  return undefined;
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
