import type {
  ServiceQuoteLineItem,
  ServiceQuoteLineList,
  ServiceQuotePriceSource,
  ServiceQuoteRow,
  ServiceQuoteStatus,
  ServiceQuotesData,
  ServiceQuotesFilters,
  ServiceQuotesPagination,
  WorkOrderYard,
} from "./service-quotes.types";

const STATUS_LABELS: Record<ServiceQuoteStatus, string> = {
  draft: "Rascunho",
  approved: "Aprovado",
  rejected: "Recusado",
  void: "Anulado",
};

const PRICE_SOURCE_LABELS: Record<ServiceQuotePriceSource, string> = {
  tariff: "Tarifa",
  manual: "Manual",
};

export function adaptServiceQuotesResponse(
  response: unknown,
  source: ServiceQuotesData["source"] = "api",
  fallbackReason?: string,
): ServiceQuotesData {
  const payload = readRecord(response);
  const dataRecord = readRecord(payload?.data);
  const itemsSource = Array.isArray(response)
    ? response
    : readArray(dataRecord?.items) ?? readArray(payload?.items) ?? readArray(payload?.data) ?? [];
  const items = itemsSource.map((item) => adaptServiceQuote(item)).filter((item): item is ServiceQuoteRow => Boolean(item));

  return {
    items,
    pagination: adaptPagination(payload, dataRecord, items.length),
    source,
    fallbackReason,
  };
}

export function adaptServiceQuoteResponse(response: unknown): ServiceQuoteRow | null {
  const payload = readRecord(response);
  return adaptServiceQuote(readRecord(payload?.data) ?? response);
}

// `resolveLabels` (opcional) devolve os rótulos humanos resolvidos (nome do serviço/cliente, código da
// OS) do item, para a busca casar o NOME e não só o UUID — o placeholder promete "OS, serviço" (veto
// cognicao-visual). Sem o resolver, cai nos ids (comportamento antigo).
export function filterServiceQuotes(
  items: readonly ServiceQuoteRow[],
  filters: { search: string; isActive: ServiceQuotesFilters["isActive"] },
  resolveLabels?: (item: ServiceQuoteRow) => (string | null | undefined)[],
): ServiceQuoteRow[] {
  const search = normalize(filters.search);

  return items.filter((item) => {
    if (filters.isActive === "active" && !item.isActive) return false;
    if (filters.isActive === "inactive" && item.isActive) return false;
    if (!search) return true;

    const haystack = [
      item.workOrderId,
      item.customerId,
      item.serviceCatalogId,
      getServiceQuoteStatusLabel(item.status),
      getServiceQuotePriceSourceLabel(item.priceSource),
      ...(resolveLabels ? resolveLabels(item) : []),
    ];
    return haystack.filter(Boolean).some((value) => normalize(String(value)).includes(search));
  });
}

export function getServiceQuoteStatusLabel(status: ServiceQuoteStatus | string): string {
  return STATUS_LABELS[status as ServiceQuoteStatus] ?? status;
}

export function getServiceQuoteStatusTone(status: ServiceQuoteStatus | string) {
  switch (status) {
    case "approved":
      return "success" as const;
    case "rejected":
      return "danger" as const;
    case "void":
      return "default" as const;
    default:
      return "info" as const; // rascunho
  }
}

export function getServiceQuotePriceSourceLabel(source: ServiceQuotePriceSource | string): string {
  return PRICE_SOURCE_LABELS[source as ServiceQuotePriceSource] ?? source;
}

// Dinheiro SEMPRE com moeda (lição B1): valor + código ISO. pt-BR.
export function formatMoney(value: number, currency: string): string {
  try {
    return new Intl.NumberFormat("pt-BR", { style: "currency", currency: currency || "BRL" }).format(value);
  } catch {
    return `${(currency || "BRL").toUpperCase()} ${value.toFixed(2)}`;
  }
}

export function formatQuantity(value: number): string {
  return new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(value);
}

/** Número para um campo de texto: "1250,5". Sem separador de milhar. */
export function formatDecimalInput(value: number): string {
  return new Intl.NumberFormat("pt-BR", { useGrouping: false, maximumFractionDigits: 2 }).format(value);
}

/** Endereço numa linha; sem endereço, o ponto no mapa; sem nenhum dos dois, "Não informado". */
export function formatQuotePlace(quote: ServiceQuoteRow, place: "service" | "destination"): string {
  const cityState = [quote[`${place}City`], quote[`${place}State`]].filter(Boolean).join(" - ");
  const zipCode = quote[`${place}ZipCode`];
  const parts = [quote[`${place}Address`], cityState, zipCode ? `CEP ${zipCode}` : null].filter(Boolean);
  const latitude = quote[`${place}Latitude`];
  const longitude = quote[`${place}Longitude`];
  if (!quote[`${place}Address`] && latitude !== null && longitude !== null) parts.push(`Ponto no mapa: ${latitude}, ${longitude}`);
  return parts.length ? parts.join(", ") : "Não informado";
}

/** Pátio da OS; `null` quando a resposta não é a combinada (falha, nunca "sem pátio"). */
export function adaptWorkOrderYard(response: unknown): WorkOrderYard | null {
  const data = readRecord(readRecord(response)?.data);
  const yardId = readString(data, ["yardId"]);
  const yardName = readString(data, ["yardName"]);
  return yardId && yardName ? { yardId, yardName } : null;
}

// Encurta um UUID de referência para densidade da lista (o valor completo fica no title da célula).
export function shortRef(value: string | null | undefined): string {
  const raw = (value ?? "").trim();
  if (!raw) return "—";
  return raw.length > 8 ? `${raw.slice(0, 8)}…` : raw;
}

export function formatServiceQuoteDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" }).format(date);
}

function adaptServiceQuote(input: unknown): ServiceQuoteRow | null {
  const item = readRecord(input);
  if (!item) return null;

  const id = readString(item, ["id"]);
  const serviceCatalogId = readString(item, ["serviceCatalogId", "service_catalog_id"]);
  if (!id || !serviceCatalogId) return null;

  return {
    id,
    workOrderId: readNullableString(item, ["workOrderId", "work_order_id"]),
    customerId: readNullableString(item, ["customerId", "customer_id"]),
    serviceCatalogId,
    sourceTariffId: readNullableString(item, ["sourceTariffId", "source_tariff_id"]),
    frozenUnitPrice: readNumber(item, ["frozenUnitPrice", "frozen_unit_price"]) ?? 0,
    frozenCurrency: readString(item, ["frozenCurrency", "frozen_currency"]) ?? "BRL",
    quantity: readNumber(item, ["quantity"]) ?? 1,
    frozenTotal: readNumber(item, ["frozenTotal", "frozen_total"]) ?? 0,
    frozenAt: readString(item, ["frozenAt", "frozen_at"]) ?? new Date().toISOString(),
    priceSource: (readString(item, ["priceSource", "price_source"]) as ServiceQuotePriceSource) ?? "tariff",
    status: (readString(item, ["status"]) as ServiceQuoteStatus) ?? "draft",
    isActive: readBoolean(item, ["isActive", "is_active"]) ?? true,
    createdAt: readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
    // Cabeçalho do documento (Ω3F-4a/4b): o list DTO pode não emitir todos → null gracioso.
    number: readNullableString(item, ["number"]),
    issuedAt: readNullableString(item, ["issuedAt", "issued_at"]),
    validUntil: readNullableString(item, ["validUntil", "valid_until"]),
    createdWorkOrderId: readNullableString(item, ["createdWorkOrderId", "created_work_order_id"]),
    notes: readNullableString(item, ["notes"]),
    vehiclePlate: readNullableString(item, ["vehiclePlate", "vehicle_plate"]),
    vehicleModel: readNullableString(item, ["vehicleModel", "vehicle_model"]),
    vehicleColor: readNullableString(item, ["vehicleColor", "vehicle_color"]),
    ownerName: readNullableString(item, ["ownerName", "owner_name"]),
    yardId: readNullableString(item, ["yardId", "yard_id"]),
    serviceAddress: readNullableString(item, ["serviceAddress", "service_address"]),
    serviceCity: readNullableString(item, ["serviceCity", "service_city"]),
    serviceState: readNullableString(item, ["serviceState", "service_state"]),
    serviceZipCode: readNullableString(item, ["serviceZipCode", "service_zip_code"]),
    serviceLatitude: readCoordinate(item, ["serviceLatitude", "service_latitude"]),
    serviceLongitude: readCoordinate(item, ["serviceLongitude", "service_longitude"]),
    destinationAddress: readNullableString(item, ["destinationAddress", "destination_address"]),
    destinationCity: readNullableString(item, ["destinationCity", "destination_city"]),
    destinationState: readNullableString(item, ["destinationState", "destination_state"]),
    destinationZipCode: readNullableString(item, ["destinationZipCode", "destination_zip_code"]),
    destinationLatitude: readCoordinate(item, ["destinationLatitude", "destination_latitude"]),
    destinationLongitude: readCoordinate(item, ["destinationLongitude", "destination_longitude"]),
    activationMode: readNullableString(item, ["activationMode", "activation_mode"]),
    // Sem versão na resposta, vai a primeira: se não for ela, o servidor recusa e a tela relê.
    version: readNumber(item, ["version"]) ?? 1,
    missingFields: (readArray(item.missingFields ?? item.missing_fields) ?? []).filter((key): key is string => typeof key === "string"),
    rejectionReason: readNullableString(item, ["rejectionReason", "rejection_reason"]),
    rejectedAt: readNullableString(item, ["rejectedAt", "rejected_at"]),
  };
}

// ---------- linhas-de-item do orçamento (leitura defensiva; total do BACKEND) ----------

export function adaptServiceQuoteLineList(response: unknown): ServiceQuoteLineList {
  const payload = readRecord(response);
  const dataRecord = readRecord(payload?.data);
  const rawItems = Array.isArray(response)
    ? response
    : readArray(dataRecord?.items) ?? readArray(payload?.items) ?? readArray(payload?.data) ?? [];
  const items = rawItems.map((item) => adaptServiceQuoteLineItem(item)).filter((item): item is ServiceQuoteLineItem => item !== null);
  const totalsRecord = dataRecord ?? payload ?? {};
  return {
    items,
    // O total vem AGREGADO do backend; o front nunca soma. Fallback 0 quando ausente.
    totalAmount: readNumber(totalsRecord, ["totalAmount", "total_amount"]) ?? 0,
    currency: readString(totalsRecord, ["currency"]) ?? items[0]?.currency ?? "BRL",
  };
}

function adaptServiceQuoteLineItem(input: unknown): ServiceQuoteLineItem | null {
  const item = readRecord(input);
  if (!item) return null;
  const id = readString(item, ["id"]);
  const serviceQuoteId = readString(item, ["serviceQuoteId", "service_quote_id"]);
  if (!id || !serviceQuoteId) return null;
  return {
    id,
    serviceQuoteId,
    tariffId: readNullableString(item, ["tariffId", "tariff_id"]),
    priceTableId: readNullableString(item, ["priceTableId", "price_table_id"]),
    description: readString(item, ["description"]) ?? "—",
    quantity: readNumber(item, ["quantity"]) ?? 0,
    unitAmount: readNumber(item, ["unitAmount", "unit_amount"]) ?? 0,
    totalAmount: readNumber(item, ["totalAmount", "total_amount"]) ?? 0,
    currency: readString(item, ["currency"]) ?? "BRL",
    source: readString(item, ["source"]) === "tariff" ? "tariff" : "manual",
    notes: readNullableString(item, ["notes"]),
  };
}

function adaptPagination(
  payload: Record<string, unknown> | undefined,
  dataRecord: Record<string, unknown> | undefined,
  fallbackTotal: number,
): ServiceQuotesPagination {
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

// Número vazio ("") viraria 0, que é um ponto no mapa: só vale número de verdade ou texto preenchido.
function readCoordinate(input: Record<string, unknown>, keys: readonly string[]): number | null {
  const filled = keys.filter((key) => input[key] !== "" && input[key] !== null);
  return readNumber(input, filled) ?? null;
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
