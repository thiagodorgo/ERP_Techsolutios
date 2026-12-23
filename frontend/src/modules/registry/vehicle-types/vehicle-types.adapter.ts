import type {
  VehicleCategory,
  VehicleTypeCreatePayload,
  VehicleTypeFieldError,
  VehicleTypeItem,
  VehicleTypesData,
  VehicleTypesFilters,
  VehicleTypesPagination,
} from "./vehicle-types.types";

const NAME_MAX = 80;
const DESCRIPTION_MAX = 500;

export const VEHICLE_CATEGORY_OPTIONS: ReadonlyArray<{ value: VehicleCategory; label: string }> = [
  { value: "MOTORCYCLE", label: "Motocicleta" },
  { value: "CAR", label: "Automóvel" },
  { value: "TRUCK", label: "Caminhão / Pesado" },
];

const CATEGORY_LABELS: Readonly<Record<VehicleCategory, string>> = {
  MOTORCYCLE: "Motocicleta",
  CAR: "Automóvel",
  TRUCK: "Caminhão / Pesado",
};

export function getVehicleCategoryLabel(category: VehicleCategory | null | undefined): string {
  if (!category) return "—";
  return CATEGORY_LABELS[category] ?? category;
}

export function adaptVehicleTypesResponse(
  response: unknown,
  source: VehicleTypesData["source"] = "api",
  fallbackReason?: string,
): VehicleTypesData {
  const payload = readRecord(response);
  const dataRecord = readRecord(payload?.data);
  const itemsSource = Array.isArray(response)
    ? response
    : readArray(dataRecord?.items) ?? readArray(payload?.items) ?? readArray(payload?.data) ?? [];
  const items = itemsSource.map((item) => adaptVehicleType(item)).filter((item): item is VehicleTypeItem => Boolean(item));

  return {
    items,
    pagination: adaptPagination(payload, dataRecord, items.length),
    source,
    fallbackReason,
  };
}

export function adaptVehicleTypeResponse(response: unknown): VehicleTypeItem | null {
  const payload = readRecord(response);
  return adaptVehicleType(readRecord(payload?.data) ?? response);
}

export function filterVehicleTypes(
  items: readonly VehicleTypeItem[],
  filters: { search: string; isActive: VehicleTypesFilters["isActive"] },
): VehicleTypeItem[] {
  const search = normalize(filters.search);

  return items.filter((item) => {
    if (filters.isActive === "active" && !item.isActive) return false;
    if (filters.isActive === "inactive" && item.isActive) return false;
    if (!search) return true;

    return [item.name, item.categoryLabel, item.description]
      .filter(Boolean)
      .some((value) => normalize(String(value)).includes(search));
  });
}

export function validateVehicleType(input: VehicleTypeCreatePayload): VehicleTypeFieldError[] {
  const errors: VehicleTypeFieldError[] = [];

  const name = (input.name ?? "").trim();
  if (!name) errors.push({ field: "name", message: "Nome é obrigatório." });
  else if (name.length > NAME_MAX) errors.push({ field: "name", message: `Nome deve ter no máximo ${NAME_MAX} caracteres.` });

  if (!isVehicleCategory(input.category)) {
    errors.push({ field: "category", message: "Selecione uma categoria fixa." });
  }

  const description = input.description ?? "";
  if (description.length > DESCRIPTION_MAX) {
    errors.push({ field: "description", message: `Descrição deve ter no máximo ${DESCRIPTION_MAX} caracteres.` });
  }

  return errors;
}

// Situação de cadastro (isActive) — "tipo de veículo" é MASCULINO ("Ativo"/"Inativo").
export function getVehicleTypeStatusLabel(isActive: boolean): string {
  return isActive ? "Ativo" : "Inativo";
}

export function getVehicleTypeStatusTone(isActive: boolean) {
  return isActive ? ("success" as const) : ("default" as const);
}

// Trunca a descrição para a densidade da lista; o texto completo fica no `title` da célula.
export function truncateText(value: string | null | undefined, max = 80): string {
  const text = (value ?? "").trim();
  if (!text) return "—";
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function formatVehicleTypeDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";

  return new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
}

export function isVehicleCategory(value: unknown): value is VehicleCategory {
  return value === "MOTORCYCLE" || value === "CAR" || value === "TRUCK";
}

function adaptVehicleType(input: unknown): VehicleTypeItem | null {
  const item = readRecord(input);
  if (!item) return null;

  const id = readString(item, ["id"]);
  const name = readString(item, ["name"]);
  if (!id || !name) return null;

  const category = readVehicleCategory(item, ["category"]);
  if (!category) return null;

  return {
    id,
    name,
    category,
    categoryLabel: getVehicleCategoryLabel(category),
    description: readNullableString(item, ["description"]),
    isActive: readBoolean(item, ["isActive", "is_active"]) ?? true,
    createdAt: readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
  };
}

function readVehicleCategory(input: Record<string, unknown>, keys: readonly string[]): VehicleCategory | undefined {
  const raw = readString(input, keys);
  if (!raw) return undefined;
  const normalized = raw.toUpperCase() as VehicleCategory;
  return isVehicleCategory(normalized) ? normalized : undefined;
}

function adaptPagination(
  payload: Record<string, unknown> | undefined,
  dataRecord: Record<string, unknown> | undefined,
  fallbackTotal: number,
): VehicleTypesPagination {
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