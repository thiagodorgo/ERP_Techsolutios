import { deriveBusinessDate } from "../../config/business-time.js";
import { FLEET_CARD_INVOICE_STATUSES, FleetCardError, type FleetCardFields, type FleetCardInvoiceStatus } from "./fleet-card.types.js";

type RawRecord = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const FIELDS: ReadonlyMap<string, keyof FleetCardFields> = new Map([
  ["label", "label"], ["operator_name", "operatorName"], ["operatorName", "operatorName"],
  ["last_digits", "lastDigits"], ["lastDigits", "lastDigits"], ["closing_day", "closingDay"], ["closingDay", "closingDay"],
  ["due_day", "dueDay"], ["dueDay", "dueDay"], ["is_active", "isActive"], ["isActive", "isActive"],
]);
/** O menor número de cartão tem 13 dígitos. Texto com 9 ou mais, somado aos 4 finais, já poderia completar um. */
const MAX_TEXT_DIGITS = 8;

/**
 * O vencimento da fatura em que a compra cai. Compra no dia do fechamento ainda entra na fatura que fecha nesse dia; depois
 * dele, na próxima. Mês sem o dia 29, 30 ou 31 usa o último dia. O vencimento fica no mês do fechamento quando o dia dele é
 * maior; senão, no mês seguinte.
 */
export function fleetCardDueDate(purchasedAt: Date, card: Pick<FleetCardFields, "closingDay" | "dueDay">): string {
  const [year, month, day] = deriveBusinessDate(purchasedAt).split("-").map(Number) as [number, number, number];
  let index = year * 12 + month - 1;
  if (day > dayInMonth(index, card.closingDay)) index += 1;
  if (card.dueDay <= card.closingDay) index += 1;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${pad((index % 12) + 1)}-${pad(dayInMonth(index, card.dueDay))}`;
}

function dayInMonth(index: number, day: number): number {
  return Math.min(day, new Date(Date.UTC(Math.floor(index / 12), (index % 12) + 1, 0)).getUTCDate());
}

const pad = (value: number) => String(value).padStart(2, "0");

export function invoiceStatus(openCents: number, dueDate: string, today: string): FleetCardInvoiceStatus {
  if (openCents <= 0) return "paid";
  return dueDate < today ? "overdue" : "open";
}

/** Só os campos do cadastro entram. Número, validade e código de segurança são recusados pelo nome e pelo conteúdo. */
export function readFleetCardFields(body: RawRecord): Partial<Omit<FleetCardFields, "lastDigits">> & { readonly lastDigits?: string | null } {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw invalid("invalid_body", "Informe os dados do cartão.");
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    const field = FIELDS.get(key);
    if (!field) {
      if (/number|numero|número|^pan$|cvv|cvc|senha|password|valid|expir/i.test(key)) throw cardNumberForbidden(key);
      throw invalid("unknown_field", "Campo não aceito no cadastro do cartão.", key);
    }
    if (value === undefined) continue;
    if (field === "label" || field === "operatorName") out[field] = readText(value, field);
    else if (field === "lastDigits") out[field] = readLastDigits(value);
    else if (field === "isActive") {
      if (typeof value !== "boolean") throw invalid("invalid_boolean", "Situação inválida.", "isActive");
      out[field] = value;
    } else out[field] = readDay(value, field);
  }
  return out;
}

/** Vale para o cadastro inteiro: na edição, o texto que não mudou também conta. */
export function assertNoCardNumber(card: Pick<FleetCardFields, "label" | "operatorName">): void {
  if (countDigits(`${card.label} ${card.operatorName}`) > MAX_TEXT_DIGITS) throw cardNumberForbidden("label");
}

function countDigits(value: string): number {
  return value.normalize("NFKC").replace(/[^\p{Nd}]/gu, "").length;
}

function readText(value: unknown, field: "label" | "operatorName"): string {
  const text = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (!text) throw invalid("required_field", field === "label" ? "Informe o apelido do cartão." : "Informe a operadora.", field);
  if (text.length > 80) throw invalid("field_too_long", "Use até 80 caracteres.", field);
  return text;
}

function readLastDigits(value: unknown): string | null {
  if (value === null || value === "") return null;
  const digits = typeof value === "string" ? value.trim() : "";
  if (countDigits(digits) > 4) throw cardNumberForbidden("lastDigits");
  if (!/^[0-9]{1,4}$/.test(digits)) throw invalid("invalid_last_digits", "Informe de 1 a 4 dígitos finais.", "lastDigits");
  return digits;
}

function readDay(value: unknown, field: "closingDay" | "dueDay"): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 31) {
    throw invalid("invalid_day", "Informe um dia de 1 a 31.", field);
  }
  return value;
}

export function readUuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID.test(value.trim())) throw invalid("invalid_uuid", "Identificador inválido.", field);
  return value.trim().toLowerCase();
}

export function readOptionalUuid(value: unknown, field: string): string | undefined {
  return value === undefined || value === null || value === "" ? undefined : readUuid(value, field);
}

export function readCivilDay(value: unknown, field: string): string {
  if (typeof value !== "string" || !DAY.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ||
      new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) throw invalid("invalid_date", "Data inválida.", field);
  return value;
}

export function readInvoiceStatus(value: unknown): FleetCardInvoiceStatus | undefined {
  if (value === undefined || value === "") return undefined;
  const status = FLEET_CARD_INVOICE_STATUSES.find((item) => item === value);
  if (!status) throw invalid("invalid_status", "Situação inválida.", "status");
  return status;
}

export function readPage(query: RawRecord, fallback = 20): { readonly limit: number; readonly offset: number } {
  const read = (value: unknown, initial: number, min: number, max: number, field: string) => {
    if (value === undefined || value === "") return initial;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < min || parsed > max) throw invalid(`invalid_${field}`, "Paginação inválida.", field);
    return parsed;
  };
  return { limit: read(query.limit, fallback, 1, 100, "limit"), offset: read(query.offset, 0, 0, 1_000_000, "offset") };
}

export function invalid(reason: string, message: string, field?: string): FleetCardError {
  return new FleetCardError(400, "FLEET_CARD_INVALID", reason, message, field);
}

function cardNumberForbidden(field: string): FleetCardError {
  return new FleetCardError(422, "FLEET_CARD_INVALID", "card_number_forbidden",
    "Não informe o número do cartão. Guarde só um apelido e até 4 dígitos finais.", field);
}
