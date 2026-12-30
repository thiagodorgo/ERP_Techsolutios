import { ApiError } from "../../../services/api/client";
import type {
  ReboqueAuthorizationFilter,
  ReboqueAuthorizationStatus,
  ReboqueItem,
  ReboquesData,
  ReboquesPagination,
  TransportadorOption,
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

// Cadastro antigo incompleto: lista o que falta para a linha 14 da tabela do dono (fornecedor, pátio, validade).
// Nada some: a linha continua na lista; o rótulo só declara o que falta.
export function reboqueMissingFields(item: ReboqueItem): string[] {
  const missing: string[] = [];
  if (!item.supplierId) missing.push("fornecedor");
  if (!item.yardId) missing.push("pátio");
  if (item.authorizationStatus === "NONE") missing.push("validade");
  return missing;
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
    yardId: "yardId" in item || "yard_id" in item ? readNullableString(item, ["yardId", "yard_id"]) : undefined,
    isActive: readBoolean(item, ["isActive", "is_active"]) ?? true,
    authorizedUntil: readOptionalNullableString(item, ["authorizedUntil", "authorized_until"]),
    authorizationStatus: readAuthorizationStatus(item),
    brand: readOptionalNullableString(item, ["brand"]),
    model: readOptionalNullableString(item, ["model"]),
    transporterPartyId: readOptionalNullableString(item, ["transporterPartyId", "transporter_party_id"]),
    trailerPlate: readOptionalNullableString(item, ["trailerPlate", "trailer_plate"]),
    createdAt: readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
  };
}

const AUTHORIZATION_STATUSES: readonly ReboqueAuthorizationStatus[] = ["VALID", "EXPIRING", "EXPIRED", "NONE"];

function readAuthorizationStatus(item: Record<string, unknown>): ReboqueAuthorizationStatus | undefined {
  const raw = readString(item, ["authorizationStatus", "authorization_status"]);
  return AUTHORIZATION_STATUSES.find((status) => status === raw);
}

const AUTHORIZATION_LABELS: Record<ReboqueAuthorizationStatus, string> = {
  VALID: "Vigente",
  EXPIRING: "Vencendo",
  EXPIRED: "Vencida",
  NONE: "Sem autorização",
};

export function getAuthorizationLabel(status: ReboqueAuthorizationStatus | undefined): string {
  return status ? AUTHORIZATION_LABELS[status] : "—";
}

export function getAuthorizationTone(status: ReboqueAuthorizationStatus | undefined) {
  if (status === "VALID") return "success" as const;
  if (status === "EXPIRING") return "warning" as const;
  if (status === "EXPIRED" || status === "NONE") return "danger" as const;
  return "default" as const;
}

/** O dia da validade: os 10 primeiros caracteres da data do servidor (já no fuso de negócio), nunca o fuso do navegador. */
export function authorizationDay(value: string | null | undefined): string | null {
  const day = value?.slice(0, 10);
  return day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

export function formatAuthorizationDay(value: string | null | undefined): string {
  const day = authorizationDay(value);
  return day ? day.split("-").reverse().join("/") : "—";
}

/** Hoje no fuso de negócio (São Paulo), como AAAA-MM-DD. */
export function businessToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function addDays(day: string, amount: number): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date + amount)).toISOString().slice(0, 10);
}

/** Endereço `?autorizacao=` ↔ filtro do servidor. */
export const AUTHORIZATION_URL_VALUES: Record<string, ReboqueAuthorizationFilter> = {
  sem: "none",
  vencendo: "expiring",
  vencida: "expired",
  vigente: "valid",
};

export function authorizationUrlValue(filter: ReboqueAuthorizationFilter): string {
  return Object.entries(AUTHORIZATION_URL_VALUES).find(([, value]) => value === filter)?.[0] ?? "";
}

const ERROR_TEXT_BY_REASON: Record<string, string> = {
  provider_vehicle_incomplete: "Confira o fornecedor e o pátio. No cadastro novo, informe também a validade da autorização.",
  branch_yard_mismatch: "A filial não corresponde ao pátio informado. Escolha uma filial do pátio selecionado.",
  renewal_not_due: "A validade atual já passa de 7 dias; a renovação a encurtaria. Nada a renovar.",
  renewal_without_authorization: "Reboque sem autorização cadastrada. Informe a data em Autorizado até.",
  renewal_vehicle_inactive: "Reboque inativo não pode ser renovado. Reative o reboque antes.",
  renewal_stale: "A validade deste reboque mudou enquanto você renovava. Conferimos a data atual; tente de novo se ainda for preciso.",
  renewal_conflicting_fields: "Não é possível renovar e informar a data ao mesmo tempo.",
  transporter_not_found: "Este transportador não está mais autorizado. Escolha outro.",
  invalid_date: "Data inválida. Informe um dia válido em Autorizado até.",
  invalid_trailer_plate: "A placa do reboque não está num formato válido.",
  duplicate_plate: "Já existe um reboque ativo com esta placa para este fornecedor.",
  inactive_plate_duplicate: "Já existe um reboque inativo com esta placa. Reative o reboque existente em vez de cadastrar outro.",
};

/** Texto em português por motivo do servidor; sem motivo conhecido, a mensagem genérica do cliente. */
export function describeReboqueError(cause: unknown, fallback: string): string {
  if (cause instanceof ApiError) return (cause.reason && ERROR_TEXT_BY_REASON[cause.reason]) || cause.message || fallback;
  return cause instanceof Error ? cause.message : fallback;
}

export function isStaleRenewal(cause: unknown): boolean {
  return cause instanceof ApiError && cause.reason === "renewal_stale";
}

export function isAuthorizationFilter(value: string): value is ReboqueAuthorizationFilter {
  return value === "valid" || value === "expiring" || value === "expired" || value === "none";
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

export function adaptTransportadores(response: unknown): TransportadorOption[] {
  const list = readArray(readRecord(response)?.data) ?? [];
  return list.flatMap((input): TransportadorOption[] => {
    const record = readRecord(input);
    const id = readString(record, ["id"]);
    if (!record || !id) return [];
    return [{ id, name: readString(record, ["displayName", "display_name"]) ?? "Nome protegido", document: readString(record, ["document"]) ?? null }];
  });
}
