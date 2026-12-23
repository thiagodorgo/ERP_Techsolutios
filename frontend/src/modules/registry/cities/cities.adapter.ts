import type {
  CitiesData,
  CitiesFilters,
  CitiesPagination,
  CityCreatePayload,
  CityFieldError,
  CityItem,
  CityKind,
} from "./cities.types";

const NAME_MAX = 160;
const VERSION_MAX = 64;
const CODE_PATTERN = /^[0-9]{2,7}$/;
const UF_PATTERN = /^[A-Z]{2}$/;

export function adaptCitiesResponse(response: unknown, source: CitiesData["source"] = "api", fallbackReason?: string): CitiesData {
  const payload = readRecord(response);
  const dataRecord = readRecord(payload?.data);
  const itemsSource = Array.isArray(response)
    ? response
    : readArray(dataRecord?.items) ?? readArray(payload?.items) ?? readArray(payload?.data) ?? [];
  const items = itemsSource.map((item) => adaptCity(item)).filter((item): item is CityItem => Boolean(item));

  return {
    items,
    pagination: adaptPagination(payload, dataRecord, items.length),
    source,
    fallbackReason,
  };
}

export function adaptCityResponse(response: unknown): CityItem | null {
  const payload = readRecord(response);
  return adaptCity(readRecord(payload?.data) ?? response);
}

export function filterCities(items: readonly CityItem[], filters: { search: string; kind: CitiesFilters["kind"] }): CityItem[] {
  const search = normalize(filters.search);

  return items.filter((item) => {
    if (filters.kind !== "all" && item.kind !== filters.kind) return false;
    if (!search) return true;

    return [item.name, item.code, item.uf]
      .filter(Boolean)
      .some((value) => normalize(String(value)).includes(search));
  });
}

export function validateCity(input: CityCreatePayload): CityFieldError[] {
  const errors: CityFieldError[] = [];

  if (input.kind !== "MUNICIPIO" && input.kind !== "UF") {
    errors.push({ field: "kind", message: "Tipo deve ser Município ou UF." });
  }

  const code = (input.code ?? "").trim();
  if (!code) errors.push({ field: "code", message: "Código IBGE é obrigatório." });
  else if (!CODE_PATTERN.test(code)) errors.push({ field: "code", message: "Código IBGE deve ter de 2 a 7 dígitos." });

  const name = (input.name ?? "").trim();
  if (!name) errors.push({ field: "name", message: "Nome é obrigatório." });
  else if (name.length > NAME_MAX) errors.push({ field: "name", message: `Nome deve ter no máximo ${NAME_MAX} caracteres.` });

  const uf = (input.uf ?? "").trim().toUpperCase();
  if (uf && !UF_PATTERN.test(uf)) errors.push({ field: "uf", message: "UF deve ser a sigla com 2 letras." });

  const version = (input.version ?? "").trim();
  if (!version) errors.push({ field: "version", message: "Versão do catálogo é obrigatória." });
  else if (version.length > VERSION_MAX) errors.push({ field: "version", message: `Versão deve ter no máximo ${VERSION_MAX} caracteres.` });

  return errors;
}

export function getCityKindLabel(kind: CityKind): string {
  return kind === "UF" ? "UF" : "Município";
}

export function formatCityCode(kind: CityKind, code: string): string {
  return kind === "UF" ? code : code;
}

function adaptCity(input: unknown): CityItem | null {
  const item = readRecord(input);
  if (!item) return null;

  const id = readString(item, ["id"]);
  const name = readString(item, ["name"]);
  const code = readString(item, ["code"]);
  if (!id || !name || !code) return null;

  const kindValue = readString(item, ["kind"]);
  if (kindValue !== "MUNICIPIO" && kindValue !== "UF") return null;
  const kind: CityKind = kindValue;

  return {
    id,
    kind,
    code,
    name,
    uf: readNullableString(item, ["uf"]),
    version: readString(item, ["version"]) ?? "",
    isAttended: readBoolean(item, ["isAttended", "is_attended"]) ?? true,
    createdAt: readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
  };
}

function adaptPagination(
  payload: Record<string, unknown> | undefined,
  dataRecord: Record<string, unknown> | undefined,
  fallbackTotal: number,
): CitiesPagination {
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