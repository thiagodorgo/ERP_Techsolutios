import { isValidLatitude, isValidLongitude } from "../pois/pois.adapter";
import { formatDecimalInput } from "./service-quotes.adapter";
import type { ServiceQuotePriceSource, ServiceQuoteRow } from "./service-quotes.types";

// B-ORCAMENTO-COMPLETO — modelo PURO do formulário de orçamento (criar e completar): o que falta, com texto de negócio, e o
// corpo que o servidor lê. O teste da raiz `tests/b-orcamento-completo-corpo-web.test.ts` entrega este corpo ao serviço real.

export type QuoteForm = {
  readonly serviceCatalogId: string;
  readonly workOrderId: string;
  readonly customerId: string;
  readonly priceSource: ServiceQuotePriceSource;
  readonly unitPrice: string;
  readonly quantity: string;
  readonly notes: string;
  readonly vehiclePlate: string;
  readonly vehicleModel: string;
  readonly vehicleColor: string;
  readonly ownerName: string;
  readonly yardId: string;
  readonly serviceAddress: string;
  readonly serviceCity: string;
  readonly serviceState: string;
  readonly serviceZipCode: string;
  readonly serviceLatitude: string;
  readonly serviceLongitude: string;
  readonly destinationAddress: string;
  readonly destinationCity: string;
  readonly destinationState: string;
  readonly destinationZipCode: string;
  readonly destinationLatitude: string;
  readonly destinationLongitude: string;
  readonly activationMode: string;
};
export type QuoteFormField = keyof QuoteForm;
export type QuoteFormErrors = Partial<Record<QuoteFormField, string>>;

export const EMPTY_QUOTE_FORM: QuoteForm = {
  serviceCatalogId: "", workOrderId: "", customerId: "", priceSource: "tariff", unitPrice: "", quantity: "1", notes: "",
  vehiclePlate: "", vehicleModel: "", vehicleColor: "", ownerName: "", yardId: "",
  serviceAddress: "", serviceCity: "", serviceState: "", serviceZipCode: "", serviceLatitude: "", serviceLongitude: "",
  destinationAddress: "", destinationCity: "", destinationState: "", destinationZipCode: "", destinationLatitude: "", destinationLongitude: "",
  activationMode: "",
};

export const QUOTE_FORM_MESSAGES = {
  serviceCatalogId: "Escolha o serviço.",
  unitPrice: "Informe o valor unitário, com no máximo duas casas decimais.",
  quantity: "A quantidade precisa ser maior que zero, com no máximo duas casas decimais.",
  vehiclePlate: "Informe a placa do veículo.",
  vehicleModel: "Informe o modelo do veículo.",
  vehicleColor: "Informe a cor do veículo.",
  ownerName: "Informe o nome do proprietário.",
  yardId: "Escolha o pátio responsável.",
  origin: "Informe a origem: endereço ou ponto no mapa.",
  destination: "Informe o destino: endereço ou ponto no mapa.",
  latitude: "Latitude inválida.",
  longitude: "Longitude inválida.",
} as const;

const MONEY_MAX = 9_999_999_999.99;

/** "1.250,50", "1250,5" e "1250.50" → 1250.5. Ponto que separa milhar nunca vira decimal. Texto estranho → `null`. */
export function parseDecimal(raw: string): number | null {
  const typed = raw.trim();
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(typed)) return Number(typed.replace(/\./g, "").replace(",", "."));
  return /^\d+([.,]\d{1,2})?$/.test(typed) ? Number(typed.replace(",", ".")) : null;
}

function parseCoordinate(raw: string): number | null {
  const typed = raw.trim().replace(",", ".");
  return /^-?\d+(\.\d+)?$/.test(typed) ? Number(typed) : null;
}

type PlaceErrors = { readonly latitude?: string; readonly longitude?: string; readonly missing?: string };

/** Endereço ou ponto no mapa. Ponto pela metade, fora da faixa ou 0/0 não vale (mesma regra do servidor). */
function checkPlace(address: string, latitude: string, longitude: string, missing: string): PlaceErrors {
  if (!latitude.trim() && !longitude.trim()) return address.trim() ? {} : { missing };
  const lat = parseCoordinate(latitude);
  const lng = parseCoordinate(longitude);
  const errors: { latitude?: string; longitude?: string } = {};
  if (lat === null || !isValidLatitude(lat)) errors.latitude = QUOTE_FORM_MESSAGES.latitude;
  if (lng === null || !isValidLongitude(lng)) errors.longitude = QUOTE_FORM_MESSAGES.longitude;
  if (errors.latitude || errors.longitude) return errors;
  return !address.trim() && lat === 0 && lng === 0 ? { missing } : {};
}

/** `completing`: o orçamento já existe; serviço, valor e quantidade estão gravados e não mudam aqui. */
export function validateQuoteForm(input: QuoteForm, completing = false, isVehicle?: boolean): QuoteFormErrors {
  const errors: Partial<Record<QuoteFormField, string>> = {};
  if (!completing) {
    if (!input.serviceCatalogId) errors.serviceCatalogId = QUOTE_FORM_MESSAGES.serviceCatalogId;
    if (input.priceSource === "manual") {
      const price = parseDecimal(input.unitPrice);
      if (price === null || price > MONEY_MAX) errors.unitPrice = QUOTE_FORM_MESSAGES.unitPrice;
    }
    const quantity = parseDecimal(input.quantity);
    if (quantity === null || quantity <= 0 || quantity > MONEY_MAX) errors.quantity = QUOTE_FORM_MESSAGES.quantity;
  }
  // F25 — só o serviço declarado como não sendo de veículo dispensa a placa.
  if (isVehicle !== false && !input.vehiclePlate.trim()) errors.vehiclePlate = QUOTE_FORM_MESSAGES.vehiclePlate;
  if (!input.vehicleModel.trim()) errors.vehicleModel = QUOTE_FORM_MESSAGES.vehicleModel;
  if (!input.vehicleColor.trim()) errors.vehicleColor = QUOTE_FORM_MESSAGES.vehicleColor;
  // Com cliente, o servidor copia o nome do cadastro; com OS, o pátio é o dela.
  if (!input.customerId && !input.ownerName.trim()) errors.ownerName = QUOTE_FORM_MESSAGES.ownerName;
  if (!input.workOrderId && !input.yardId) errors.yardId = QUOTE_FORM_MESSAGES.yardId;
  const origin = checkPlace(input.serviceAddress, input.serviceLatitude, input.serviceLongitude, QUOTE_FORM_MESSAGES.origin);
  if (origin.missing) errors.serviceAddress = origin.missing;
  if (origin.latitude) errors.serviceLatitude = origin.latitude;
  if (origin.longitude) errors.serviceLongitude = origin.longitude;
  const destination = checkPlace(input.destinationAddress, input.destinationLatitude, input.destinationLongitude, QUOTE_FORM_MESSAGES.destination);
  if (destination.missing) errors.destinationAddress = destination.missing;
  if (destination.latitude) errors.destinationLatitude = destination.latitude;
  if (destination.longitude) errors.destinationLongitude = destination.longitude;
  return errors;
}

/**
 * Criar leva a chave de reenvio; completar leva a versão que a pessoa viu. Criando, campo vazio não vai; completando, vai
 * vazio (`null`), para o que a pessoa apagou sair do orçamento.
 */
export function buildServiceQuoteBody(
  input: QuoteForm,
  meta: { readonly clientActionId: string } | { readonly expectedVersion: number },
): Record<string, unknown> {
  const typed = (value: string) => value.trim() || null;
  const data: Record<string, unknown> = {
    vehicle_plate: typed(input.vehiclePlate.toUpperCase()),
    vehicle_model: typed(input.vehicleModel),
    vehicle_color: typed(input.vehicleColor),
    service_address: typed(input.serviceAddress),
    service_city: typed(input.serviceCity),
    service_state: typed(input.serviceState.toUpperCase()),
    service_zip_code: typed(input.serviceZipCode),
    service_latitude: parseCoordinate(input.serviceLatitude),
    service_longitude: parseCoordinate(input.serviceLongitude),
    destination_address: typed(input.destinationAddress),
    destination_city: typed(input.destinationCity),
    destination_state: typed(input.destinationState.toUpperCase()),
    destination_zip_code: typed(input.destinationZipCode),
    destination_latitude: parseCoordinate(input.destinationLatitude),
    destination_longitude: parseCoordinate(input.destinationLongitude),
    activation_mode: typed(input.activationMode),
  };
  if (!input.customerId) data.owner_name = typed(input.ownerName);
  if (!input.workOrderId) data.yard_id = typed(input.yardId);
  if ("expectedVersion" in meta) return { ...data, expected_version: meta.expectedVersion };

  const created: Record<string, unknown> = {
    service_catalog_id: input.serviceCatalogId,
    work_order_id: typed(input.workOrderId),
    customer_id: typed(input.customerId),
    price_source: input.priceSource,
    unit_price: input.priceSource === "manual" ? parseDecimal(input.unitPrice) : null,
    quantity: parseDecimal(input.quantity),
    notes: typed(input.notes),
    ...data,
    client_action_id: meta.clientActionId,
  };
  return Object.fromEntries(Object.entries(created).filter(([, value]) => value !== null));
}

export function quoteFormFrom(row: ServiceQuoteRow): QuoteForm {
  const coordinate = (value: number | null) => (value === null ? "" : String(value));
  return {
    serviceCatalogId: row.serviceCatalogId,
    workOrderId: row.workOrderId ?? "",
    customerId: row.customerId ?? "",
    priceSource: row.priceSource,
    unitPrice: formatDecimalInput(row.frozenUnitPrice),
    quantity: formatDecimalInput(row.quantity),
    notes: row.notes ?? "",
    vehiclePlate: row.vehiclePlate ?? "",
    vehicleModel: row.vehicleModel ?? "",
    vehicleColor: row.vehicleColor ?? "",
    ownerName: row.ownerName ?? "",
    yardId: row.yardId ?? "",
    serviceAddress: row.serviceAddress ?? "",
    serviceCity: row.serviceCity ?? "",
    serviceState: row.serviceState ?? "",
    serviceZipCode: row.serviceZipCode ?? "",
    serviceLatitude: coordinate(row.serviceLatitude),
    serviceLongitude: coordinate(row.serviceLongitude),
    destinationAddress: row.destinationAddress ?? "",
    destinationCity: row.destinationCity ?? "",
    destinationState: row.destinationState ?? "",
    destinationZipCode: row.destinationZipCode ?? "",
    destinationLatitude: coordinate(row.destinationLatitude),
    destinationLongitude: coordinate(row.destinationLongitude),
    activationMode: row.activationMode ?? "",
  };
}

/** O orçamento mudou com a janela aberta: o que a pessoa digitou fica; o que ela não tocou passa a ser o valor novo. */
export function mergeQuoteForm(current: QuoteForm, opened: QuoteForm, latest: QuoteForm): QuoteForm {
  const merged: Record<string, string> = { ...latest };
  for (const field of Object.keys(current) as QuoteFormField[]) {
    if (current[field] !== opened[field]) merged[field] = current[field];
  }
  return merged as QuoteForm;
}

/** Uma chave por conteúdo: o mesmo corpo reenviado leva a mesma chave; corpo mudado leva outra. */
export function createClientActionKey(newId: () => string): (content: unknown) => string {
  let id = newId();
  let sent: string | null = null;
  return (content) => {
    const fingerprint = JSON.stringify(content);
    if (sent !== null && sent !== fingerprint) id = newId();
    sent = fingerprint;
    return id;
  };
}
