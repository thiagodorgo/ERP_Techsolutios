import { formatBRL } from "../../registry/service-catalog/service-catalog.adapter";
import type {
  FuelPaymentMode,
  FuelLog,
  FuelLogDraft,
  FuelLogFieldError,
  FuelLogsData,
  FuelLogsPagination,
  FuelLogsStatusFilter,
  StationType,
} from "./fuel-logs.types";

const STATION_MAX = 120;
const NOTES_MAX = 2000;

// Combustível: token técnico do backend -> rótulo PT-BR (nunca exibir o token cru na UI).
export const FUEL_TYPE_OPTIONS = [
  { value: "gasolina", label: "Gasolina" },
  { value: "etanol", label: "Etanol" },
  { value: "diesel", label: "Diesel" },
  { value: "diesel_s10", label: "Diesel S10" },
  { value: "gnv", label: "GNV" },
  { value: "eletrico", label: "Elétrico" },
] as const;

const FUEL_TYPE_VALUES = FUEL_TYPE_OPTIONS.map((option) => option.value);

// Ω4C PR-05 — Posto: enum-app interno/externo (contrato) -> rótulo PT-BR (§3, nunca o token cru).
export const STATION_TYPE_OPTIONS: readonly { value: StationType; label: string }[] = [
  { value: "external", label: "Externo" },
  { value: "internal", label: "Interno (posto próprio)" },
];

export function getStationTypeLabel(value: string | null | undefined): string {
  if (value === "internal") return "Interno";
  if (value === "external") return "Externo";
  return "—";
}

export function getStationTypeTone(value: string | null | undefined) {
  return value === "internal" ? ("info" as const) : ("default" as const);
}

// Valor Unitário (R$/L) do AutEM: DERIVADO de total/litros, exibido read-only, jamais persistido
// (mesma disciplina do km/L — nunca fabricar). "—" quando não há litros válidos (evita divisão por zero).
export function formatUnitValue(totalValue: number | null | undefined, liters: number | null | undefined): string {
  if (totalValue == null || liters == null || !Number.isFinite(totalValue) || !Number.isFinite(liters) || liters <= 0) {
    return "—";
  }
  return `${formatBRL(totalValue / liters)}/L`;
}

// Reexport do formatador de moeda do repo (fonte única — Catálogo de Serviço).
export { formatBRL };

export function adaptFuelLogsResponse(response: unknown, source: FuelLogsData["source"] = "api", fallbackReason?: string): FuelLogsData {
  const payload = readRecord(response);
  const dataRecord = readRecord(payload?.data);
  const itemsSource = Array.isArray(response)
    ? response
    : readArray(dataRecord?.items) ?? readArray(payload?.items) ?? readArray(payload?.data) ?? [];
  const items = itemsSource.map((item) => adaptFuelLog(item)).filter((item): item is FuelLog => Boolean(item));

  return {
    items,
    pagination: adaptPagination(payload, dataRecord, items.length),
    source,
    fallbackReason,
  };
}

export function adaptFuelLogResponse(response: unknown): FuelLog | null {
  const payload = readRecord(response);
  return adaptFuelLog(readRecord(payload?.data) ?? response);
}

export type FuelLogFilterCriteria = {
  readonly search: string;
  readonly isActive: FuelLogsStatusFilter;
  readonly vehicleId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly resolveVehicleName?: (vehicleId: string) => string | undefined;
};

export function filterFuelLogs(items: readonly FuelLog[], criteria: FuelLogFilterCriteria): FuelLog[] {
  const search = normalize(criteria.search);
  const fromTs = criteria.from ? Date.parse(`${criteria.from}T00:00:00`) : undefined;
  const toTs = criteria.to ? Date.parse(`${criteria.to}T23:59:59.999`) : undefined;

  return items.filter((log) => {
    if (criteria.isActive === "active" && !log.isActive) return false;
    if (criteria.isActive === "inactive" && log.isActive) return false;
    if (criteria.vehicleId && log.vehicleId !== criteria.vehicleId) return false;

    const ts = Date.parse(log.fueledAt);
    if (Number.isFinite(ts)) {
      if (fromTs !== undefined && Number.isFinite(fromTs) && ts < fromTs) return false;
      if (toTs !== undefined && Number.isFinite(toTs) && ts > toTs) return false;
    }

    if (!search) return true;
    const vehicleName = criteria.resolveVehicleName?.(log.vehicleId) ?? "";
    return [vehicleName, log.station, log.supplierName, log.notes, getFuelTypeLabel(log.fuelType)]
      .filter(Boolean)
      .some((value) => normalize(String(value)).includes(search));
  });
}

export function validateFuelLog(input: FuelLogDraft): FuelLogFieldError[] {
  const errors: FuelLogFieldError[] = [];

  if (!input.vehicleId?.trim()) errors.push({ field: "vehicleId", message: "Selecione a viatura." });

  const fueledAt = (input.fueledAt ?? "").trim();
  if (!fueledAt) errors.push({ field: "fueledAt", message: "Informe a data do abastecimento." });
  else if (Number.isNaN(new Date(fueledAt).getTime())) errors.push({ field: "fueledAt", message: "Data do abastecimento inválida." });

  if (!input.fuelType || !FUEL_TYPE_VALUES.includes(input.fuelType as (typeof FUEL_TYPE_VALUES)[number])) {
    errors.push({ field: "fuelType", message: "Selecione o combustível." });
  }

  if (input.liters === undefined || !Number.isFinite(input.liters) || input.liters <= 0) {
    errors.push({ field: "liters", message: "Litros deve ser maior que zero." });
  }

  if (input.totalValue === undefined || !Number.isFinite(input.totalValue) || input.totalValue < 0) {
    errors.push({ field: "totalValue", message: "Valor deve ser igual ou maior que zero." });
  }

  if (input.odometer === undefined || !Number.isInteger(input.odometer) || input.odometer < 0) {
    errors.push({ field: "odometer", message: "Odômetro deve ser um número inteiro (0 ou mais)." });
  }

  const station = (input.station ?? "").trim();
  if (station && station.length > STATION_MAX) errors.push({ field: "station", message: `Identificação do posto deve ter no máximo ${STATION_MAX} caracteres.` });

  // Ω4C PR-05 — RN-ABA-01/02 (espelho client do backend): EXTERNO exige fornecedor; INTERNO nunca leva
  // fornecedor (a UI já limpa o campo ao trocar para interno, então aqui só barramos o caso externo sem
  // fornecedor). O backend é a autoridade final (422 supplier_required_for_external / _not_allowed).
  if (input.stationType === "external" && !input.supplierId?.trim()) {
    errors.push({ field: "supplierId", message: "Selecione o fornecedor do abastecimento externo." });
  }

  const notes = input.notes ?? "";
  if (notes.length > NOTES_MAX) errors.push({ field: "notes", message: `Observações devem ter no máximo ${NOTES_MAX} caracteres.` });

  return errors;
}

// R1.2 — odômetro regressivo: o backend responde 422 (error.reason="odometer_regressive").
// O cliente só conhece o status (a resposta crua não é exposta pela ApiError); em F1 o único 422
// documentado de FuelLog é esse, então mapeamos status 422 -> erro sob o campo Odômetro.
export const ODOMETER_REGRESSIVE_MESSAGE =
  "Odômetro menor que o último registrado para esta viatura. Corrija a leitura para continuar.";

// O pedido com esta chave já foi gravado com outros dados (a resposta se perdeu e a pessoa mudou algo antes de reenviar).
export const FUEL_LOG_ALREADY_SAVED_MESSAGE = "Este abastecimento já foi gravado. Confira na lista.";

const FLEET_CARD_MESSAGES: Readonly<Record<string, string>> = {
  fleet_card_required: "Escolha o cartão da frota.",
  fleet_card_unavailable: "Este cartão não está mais disponível. Escolha outro.",
  fleet_card_mode_conflict: "O cartão da frota só vale para o posto externo pago com cartão da frota.",
  fleet_card_due_date_mismatch: "O vencimento é o da fatura do cartão. Escolha o cartão de novo.",
};

export type FuelLogSubmitFeedback = {
  readonly field?: FuelLogFieldError["field"];
  readonly message: string;
};

export function interpretFuelLogSubmitError(error: unknown): FuelLogSubmitFeedback {
  const reason = readErrorReason(error);
  if (reason === "client_action_conflict") return { message: FUEL_LOG_ALREADY_SAVED_MESSAGE };
  if (reason === "fuel_operator_required") {
    return { field: "operatorId", message: "Informe quem realizou o abastecimento." };
  }
  if (reason === "fuel_operator_invalid") {
    return { field: "operatorId", message: "Informe um operador ativo da organização que você possa selecionar." };
  }
  const cardMessage = reason ? FLEET_CARD_MESSAGES[reason] : undefined;
  if (cardMessage) return { field: "fleetCardId", message: cardMessage };
  if (reason === "fleet_cost_already_paid") {
    return { message: "A conta deste abastecimento já tem pagamento. Estorne a baixa antes de mudar o cartão ou o vencimento." };
  }
  if (readErrorStatus(error) === 422) {
    return { field: "odometer", message: ODOMETER_REGRESSIVE_MESSAGE };
  }
  if (error instanceof Error && error.message) return { message: error.message };
  return { message: "Não foi possível salvar o abastecimento. Tente novamente." };
}

const ACTION_KEY_STORAGE = "erp.fuel-log.client-action-id";

type ActionKeyStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

// Chave do lançamento de abastecimento. `take` devolve sempre a mesma até o `release`, inclusive depois de recarregar a
// página: ela fica no sessionStorage até o servidor confirmar ou a pessoa fechar o formulário. Sem armazenamento (modo
// restrito do navegador), a chave vale só enquanto o formulário estiver aberto.
export function createFuelLogClientActionKeySource(storage: ActionKeyStorage | undefined = sessionStorageOrUndefined()) {
  let current: string | undefined;
  return {
    take(): string {
      current = readStoredKey(storage) ?? current ?? crypto.randomUUID();
      try {
        storage?.setItem(ACTION_KEY_STORAGE, current);
      } catch {
        // Cota ou modo restrito: segue com a chave em memória.
      }
      return current;
    },
    release(): void {
      current = undefined;
      try {
        storage?.removeItem(ACTION_KEY_STORAGE);
      } catch {
        // Idem.
      }
    },
  };
}

function readStoredKey(storage: ActionKeyStorage | undefined): string | undefined {
  try {
    const stored = storage?.getItem(ACTION_KEY_STORAGE);
    // Só reaproveita o que o servidor aceita (UUID); valor adulterado é trocado.
    return stored && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(stored) ? stored : undefined;
  } catch {
    return undefined;
  }
}

function sessionStorageOrUndefined(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.sessionStorage;
  } catch {
    return undefined;
  }
}

export type FuelTotals = {
  readonly count: number;
  readonly totalLiters: number;
  readonly totalValue: number;
  // km/L médio da frota = média das eficiências por viatura na janela (R1.3). `null` sem dados derivados.
  readonly fleetKmPerL: number | null;
  readonly vehiclesWithEfficiency: number;
};

export function computeFuelTotals(items: readonly FuelLog[]): FuelTotals {
  let totalLiters = 0;
  let totalValue = 0;
  const perVehicle = new Map<string, { dist: number; liters: number }>();

  for (const log of items) {
    if (Number.isFinite(log.liters)) totalLiters += log.liters;
    if (Number.isFinite(log.totalValue)) totalValue += log.totalValue;

    // Só lançamentos com eficiência derivada (não-baseline) entram na média por viatura.
    if (log.kmPerLiter != null && log.distanceKm != null && log.distanceKm > 0 && log.liters > 0) {
      const agg = perVehicle.get(log.vehicleId) ?? { dist: 0, liters: 0 };
      agg.dist += log.distanceKm;
      agg.liters += log.liters;
      perVehicle.set(log.vehicleId, agg);
    }
  }

  const vehicleAverages: number[] = [];
  for (const { dist, liters } of perVehicle.values()) {
    if (liters > 0) vehicleAverages.push(dist / liters);
  }
  const fleetKmPerL = vehicleAverages.length > 0 ? vehicleAverages.reduce((sum, value) => sum + value, 0) / vehicleAverages.length : null;

  return { count: items.length, totalLiters, totalValue, fleetKmPerL, vehiclesWithEfficiency: vehicleAverages.length };
}

export function getFuelTypeLabel(value: string | null | undefined): string {
  return FUEL_TYPE_OPTIONS.find((option) => option.value === value)?.label ?? "—";
}

export function getFuelStatusLabel(isActive: boolean): string {
  return isActive ? "Ativo" : "Inativo";
}

export function getFuelStatusTone(isActive: boolean) {
  return isActive ? ("success" as const) : ("default" as const);
}

// pt-BR: remove separador de milhar (ponto antes de 3 dígitos) e usa vírgula como decimal.
export function parsePtBrNumber(value: string | null | undefined): number | undefined {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return undefined;
  const normalized = trimmed.replace(/\.(?=\d{3}\b)/g, "").replace(",", ".");
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function parseIntStrict(value: string | null | undefined): number | undefined {
  const trimmed = (value ?? "").trim();
  if (!trimmed || !/^-?\d+$/.test(trimmed)) return undefined;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) ? parsed : undefined;
}

export function formatLiters(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `${value.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} L`;
}

// km/L derivado: "—" honesto para o baseline (sem odômetro anterior), valor ausente OU Δodômetro≤0.
// RN-ABA-04 — o backend já devolve null quando Δ≤0; a guarda `<= 0` aqui garante que nenhum consumo
// zerado/negativo fabricado apareça na UI mesmo diante de payload legado.
export function formatKmPerLiter(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) return "—";
  return value.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatOdometer(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `${Math.round(value).toLocaleString("pt-BR")} km`;
}

export function formatFuelDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";

  return new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function adaptFuelLog(input: unknown): FuelLog | null {
  const item = readRecord(input);
  if (!item) return null;

  const id = readString(item, ["id"]);
  const vehicleId = readString(item, ["vehicleId", "vehicle_id"]);
  if (!id || !vehicleId) return null;

  const liters = readNumber(item, ["liters"]) ?? 0;
  const totalValue = readNumber(item, ["totalValue", "total_value"]) ?? 0;
  const odometer = readNumber(item, ["odometer"]) ?? 0;

  return {
    id,
    vehicleId,
    operatorId: readNullableString(item, ["operatorId", "operator_id"]),
    workOrderId: readNullableString(item, ["workOrderId", "work_order_id"]),
    fueledAt: readString(item, ["fueledAt", "fueled_at"]) ?? new Date().toISOString(),
    fuelType: readString(item, ["fuelType", "fuel_type"]) ?? "gasolina",
    liters,
    totalValue,
    odometer,
    station: readNullableString(item, ["station"]),
    // Ω4C PR-05 — posto interno/externo (default external, compat) + fornecedor (id + nome como label §2.8).
    stationType: readStationType(item),
    supplierId: readNullableString(item, ["supplierId", "supplier_id"]),
    supplierName: readNullableString(item, ["supplierName", "supplier_name"]),
    paymentMode: readPaymentMode(item),
    paymentDueDate: readNullableString(item, ["paymentDueDate", "payment_due_date"]),
    fleetCardId: readNullableString(item, ["fleetCardId", "fleet_card_id"]),
    notes: readNullableString(item, ["notes"]),
    isActive: readBoolean(item, ["isActive", "is_active"]) ?? true,
    // Derivados read-only: passam direto do DTO; `null` preservado (baseline).
    kmPerLiter: readNullableNumber(item, ["kmPerLiter", "km_per_liter"]),
    distanceKm: readNullableNumber(item, ["distanceKm", "distance_km"]),
    createdAt: readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
    updatedAt: readString(item, ["updatedAt", "updated_at"]) ?? readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
  };
}

function readPaymentMode(item: Record<string, unknown>): FuelPaymentMode {
  const value = readString(item, ["paymentMode", "payment_mode"]);
  return PAYMENT_MODES.find((mode) => mode === value) ?? "not_informed";
}

const PAYMENT_MODES: readonly FuelPaymentMode[] = ["on_account", "paid_now", "fleet_card", "internal", "expense_report", "not_informed"];

function adaptPagination(
  payload: Record<string, unknown> | undefined,
  dataRecord: Record<string, unknown> | undefined,
  fallbackTotal: number,
): FuelLogsPagination {
  const pagination = readRecord(dataRecord?.pagination) ?? readRecord(payload?.pagination);
  return {
    limit: readNumber(pagination, ["limit"]) ?? 20,
    offset: readNumber(pagination, ["offset"]) ?? 0,
    total: readNumber(pagination, ["total"]) ?? fallbackTotal,
  };
}

function readErrorReason(error: unknown): string | undefined {
  const reason = error && typeof error === "object" ? (error as { reason?: unknown }).reason : undefined;
  return typeof reason === "string" ? reason : undefined;
}

function readErrorStatus(error: unknown): number | undefined {
  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number") return status;
  }
  return undefined;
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

function readNullableNumber(input: Record<string, unknown>, keys: readonly string[]): number | null {
  return readNumber(input, keys) ?? null;
}

// Posto interno/externo: só aceita os termos do contrato; qualquer outra coisa cai no default `external`
// (compat com logs legados que só tinham `station` texto-livre).
function readStationType(input: Record<string, unknown>): StationType {
  const raw = readString(input, ["stationType", "station_type"]);
  return raw === "internal" ? "internal" : "external";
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
