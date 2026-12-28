import { ApiError } from "../../../services/api/client";
import type { GuincheiroItem, GuincheirosData, GuincheirosPagination } from "./guincheiros.types";

// Adaptador REST → modelo. Mesmo padrão defensivo de reboques.adapter: aceita a lista crua em array,
// `data.items`, `items` ou `data`, e lê cada campo pelos nomes camelCase/snake_case que o backend publica
// (`/api/v1/tow-drivers`). Falha de leitura = item descartado, nunca lança.
export function adaptGuincheirosResponse(
  response: unknown,
  source: GuincheirosData["source"] = "api",
  fallbackReason?: string,
): GuincheirosData {
  const payload = readRecord(response);
  const dataRecord = readRecord(payload?.data);
  const itemsSource = Array.isArray(response)
    ? response
    : readArray(dataRecord?.items) ?? readArray(payload?.items) ?? readArray(payload?.data) ?? [];
  const items = itemsSource.map((item) => adaptGuincheiro(item)).filter((item): item is GuincheiroItem => Boolean(item));

  return {
    items,
    pagination: adaptPagination(payload, dataRecord, items.length),
    source,
    fallbackReason,
  };
}

export function adaptGuincheiroResponse(response: unknown): GuincheiroItem | null {
  const payload = readRecord(response);
  return adaptGuincheiro(readRecord(payload?.data) ?? response);
}

// Situação de cadastro (isActive) — guincheiro é MASCULINO ("Ativo"/"Inativo").
export function getGuincheiroStatusLabel(isActive: boolean): string {
  return isActive ? "Ativo" : "Inativo";
}

export function getGuincheiroStatusTone(isActive: boolean) {
  return isActive ? ("success" as const) : ("default" as const);
}

const ERROR_TEXT_BY_REASON: Record<string, string> = {
  missing_required_fields: "Guincheiro precisa de nome, fornecedor e pátio — complete os três antes de salvar.",
  yard_not_found: "O pátio informado não existe (ou não faz parte do seu alcance). Escolha outro pátio.",
  user_already_linked: "Este usuário já está vinculado a um guincheiro.",
  vehicle_not_found: "O equipamento escolhido não foi encontrado. Escolha outro.",
  supplier_mismatch: "O equipamento escolhido é de outro fornecedor. Escolha um do mesmo fornecedor do guincheiro.",
};

/** Texto em português por motivo do servidor; sem motivo conhecido, a mensagem genérica do cliente. */
export function describeGuincheiroError(cause: unknown, fallback: string): string {
  if (cause instanceof ApiError) return (cause.reason && ERROR_TEXT_BY_REASON[cause.reason]) || cause.message || fallback;
  return cause instanceof Error ? cause.message : fallback;
}

function adaptGuincheiro(input: unknown): GuincheiroItem | null {
  const item = readRecord(input);
  if (!item) return null;

  const id = readString(item, ["id"]);
  const fullName = readNullableString(item, ["fullName", "full_name"]);
  if (!id) return null;

  return {
    id,
    fullName,
    userId: readNullableString(item, ["userId", "user_id"]),
    supplierId: readNullableString(item, ["supplierId", "supplier_id"]),
    yardId: readOptionalNullableString(item, ["yardId", "yard_id"]),
    usualVehicleId: readOptionalNullableString(item, ["usualVehicleId", "usual_vehicle_id"]),
    isActive: readBoolean(item, ["isActive", "is_active"]) ?? true,
    createdAt: readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
  };
}

function adaptPagination(
  payload: Record<string, unknown> | undefined,
  dataRecord: Record<string, unknown> | undefined,
  fallbackTotal: number,
): GuincheirosPagination {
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