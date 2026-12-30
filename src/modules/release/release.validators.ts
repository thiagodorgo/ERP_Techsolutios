import { localDateStr } from "../../utils/local-calendar.js";
import { endOfLocalDay } from "../charging/charge.accrual.js";
import { parsePlate } from "../provider-vehicles/provider-vehicle.validators.js";
import { INVOICE_RECIPIENT_ROLES, RECIPIENT_RELATIONSHIPS, TRANSPORT_MODES, ReleaseError, type InvoiceRecipientRole, type RecipientContactFields, type RecipientRelationship, type TransportMode } from "./release.types.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseRequiredUuid(value: unknown, field: string): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new ReleaseError(400, "RELEASE_INVALID", "required_field", `${field} is required.`);
  }
  if (!uuidPattern.test(normalized)) {
    throw new ReleaseError(400, "RELEASE_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return normalized;
}

export function parseOptionalUuid(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return parseRequiredUuid(value, field);
}

export function optionalString(value: unknown, maxLength = 500): string | undefined {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) return undefined;
  if (normalized.length > maxLength) {
    throw new ReleaseError(400, "RELEASE_INVALID", "field_too_long", `field must be at most ${maxLength} characters.`);
  }
  return normalized;
}

// Quem retira: nome + documento (PII — SÓ na tabela de domínio, jamais no payload da cadeia/audit — §2.8). Limite
// generoso (nome completo/procurador); a minimização de exposição é do DTO/allowlist, não do input.
export function parseRecipientName(value: unknown): string | undefined {
  return optionalString(value, 200);
}

export function parseRecipientDocument(value: unknown): string | undefined {
  return optionalString(value, 60);
}

export function parseRecipientRelationship(value: unknown): RecipientRelationship | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!(RECIPIENT_RELATIONSHIPS as readonly string[]).includes(normalized)) {
    throw new ReleaseError(
      400,
      "RELEASE_INVALID",
      "invalid_relationship",
      `recipientRelationship must be one of: ${RECIPIENT_RELATIONSHIPS.join(", ")}.`,
    );
  }
  return normalized as RecipientRelationship;
}

// B-LEG-M08-03 — quem recebe a nota: proprietário, procurador ou condutor (o M07 consome). App-validado.
export function parseInvoiceRecipientRole(value: unknown): InvoiceRecipientRole | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!(INVOICE_RECIPIENT_ROLES as readonly string[]).includes(normalized)) {
    throw new ReleaseError(
      400,
      "RELEASE_INVALID",
      "invalid_invoice_recipient",
      `invoiceRecipient must be one of: ${INVOICE_RECIPIENT_ROLES.join(", ")}.`,
    );
  }
  return normalized as InvoiceRecipientRole;
}

// B-LEG-M01-06a — modo de transporte (molde: parseRecipientRelationship; app-validado, CHECK no banco).
export function parseTransportMode(value: unknown): TransportMode | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!(TRANSPORT_MODES as readonly string[]).includes(normalized)) {
    throw new ReleaseError(
      400,
      "RELEASE_INVALID",
      "invalid_transport_mode",
      `transportMode must be one of: ${TRANSPORT_MODES.join(", ")}.`,
    );
  }
  return normalized as TransportMode;
}

// B-LEG-M01-06a — placa do transportador terceiro. REUSA o parsePlate de provider-vehicles (semântica única,
// decisoes-dono:105–111) e traduz o erro para o vocabulário do domínio release: 400 invalid_carrier_plate.
// A normalização (caixa alta, sem hífen) é a do parsePlate — placa digitada em minúscula acha a mesma autorização.
export function parseCarrierPlate(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  try {
    return parsePlate(value);
  } catch {
    throw new ReleaseError(
      400,
      "RELEASE_INVALID",
      "invalid_carrier_plate",
      "carrier_plate must be 7 alphanumeric characters (Brazilian plate format).",
    );
  }
}

// B-LEG-M01-06a (§1 item 3) — declaração de transporte do corpo: por terceiro exige a placa (o CHECK do banco repete).
export function parseTransport(body: Record<string, unknown>): { transportMode?: TransportMode; carrierPlate?: string } {
  const transportMode = parseTransportMode(body.transport_mode ?? body.transportMode);
  const carrierPlate = parseCarrierPlate(body.carrier_plate ?? body.carrierPlate);
  if (transportMode === "THIRD_PARTY" && !carrierPlate) {
    throw new ReleaseError(422, "RELEASE_INVALID", "carrier_plate_missing", "A third-party transport requires the carrier plate.");
  }
  return { transportMode, carrierPlate };
}

// Tamanhos das colunas recipient_* do schema.prisma.
export const RECIPIENT_CONTACT_MAX: Record<keyof RecipientContactFields, number> = {
  recipientPhone: 20,
  recipientPostalCode: 9,
  recipientStreet: 120,
  recipientNumber: 20,
  recipientComplement: 60,
  recipientNeighborhood: 80,
  recipientCity: 80,
  recipientState: 2,
};

// Dígitos, espaço, hífen, parênteses e + inicial; 8 a 11 dígitos, ou +55 seguido deles.
export function isRecipientPhone(value: unknown): value is string {
  if (typeof value !== "string" || value.length > RECIPIENT_CONTACT_MAX.recipientPhone || !/^\+?[\d\s()-]+$/.test(value)) return false;
  const digits = value.replace(/\D/g, "");
  if (value.startsWith("+") && !digits.startsWith("55")) return false;
  const national = value.startsWith("+") ? digits.slice(2) : digits;
  return national.length >= 8 && national.length <= 11;
}

// B-LEG-M01-06a — telefone do retirador (PII — §2.8: só na tabela de domínio). T-09: fora do formato → 422
// recipient_phone_invalid (fail-closed para não-string).
export function parseRecipientPhone(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const normalized = typeof value === "string" ? value.trim() : value;
  if (!isRecipientPhone(normalized)) {
    throw new ReleaseError(
      422,
      "RELEASE_INVALID",
      "recipient_phone_invalid",
      "recipient_phone must have 8 to 11 digits (mask and +55 accepted).",
    );
  }
  return normalized;
}

// B-LEG-M01-06a — contato de quem retira vindo do corpo (o pré-preenchimento pela pessoa é do service).
export function parseRecipientContacts(body: Record<string, unknown>): RecipientContactFields {
  const text = (snake: string, camel: keyof RecipientContactFields) => optionalString(body[snake] ?? body[camel], RECIPIENT_CONTACT_MAX[camel]);
  return {
    recipientPhone: parseRecipientPhone(body.recipient_phone ?? body.recipientPhone),
    recipientPostalCode: text("recipient_postal_code", "recipientPostalCode"),
    recipientStreet: text("recipient_street", "recipientStreet"),
    recipientNumber: text("recipient_number", "recipientNumber"),
    recipientComplement: text("recipient_complement", "recipientComplement"),
    recipientNeighborhood: text("recipient_neighborhood", "recipientNeighborhood"),
    recipientCity: text("recipient_city", "recipientCity"),
    recipientState: text("recipient_state", "recipientState"),
  };
}

// B-LEG-M01-06a — data INFORMADA da liberação (P-06-2=A, OPÇÃO A: passada/hoje passam; futura recusa com
// 422 release_date_informed_future). Formato yyyy-mm-dd fechado; malformada → 422
// release_date_informed_invalid. "hoje" é a DATA no fuso do pátio (Intl en-CA); released_at continua o
// instante real do servidor (o campo é declarativo).
export function parseReleaseDateInformed(value: unknown, now: Date, timezone: string): Date | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const normalized = typeof value === "string" ? value.trim() : "";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(normalized);
  if (!match) {
    throw new ReleaseError(
      422,
      "RELEASE_INVALID",
      "release_date_informed_invalid",
      "release_date_informed must be a valid date in yyyy-mm-dd format.",
    );
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) {
    throw new ReleaseError(
      422,
      "RELEASE_INVALID",
      "release_date_informed_invalid",
      "release_date_informed must be a valid date in yyyy-mm-dd format.",
    );
  }
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  if (normalized > today) {
    throw new ReleaseError(
      422,
      "RELEASE_INVALID",
      "release_date_informed_future",
      "release_date_informed cannot be a future date.",
    );
  }
  return parsed;
}

// Referência do ato da autoridade (nº decisão/ofício — white-label, texto livre curto; sem PII do proprietário).
export function parseAuthorityReference(value: unknown): string | undefined {
  return optionalString(value, 120);
}

// Ω5P PR-10b (CTB art. 271 §2º / Res. 1025 art. 23 §1º) — prazo para o veículo reapresentar-se após a saída p/
// reparo. Limite: fim do 60º dia civil contado no fuso do pátio. Ausente/malformado → 400; além do limite → 422. O perfil não tem campo
// de override (exigiria migração — fora desta fatia). O reason é ÚNICO (repair_deadline_invalid), diferenciado
// pelo statusCode (400 vs 422); o guard re-checa a presença como 409 defensivo.
export const REPAIR_REPRESENTATION_MAX_DAYS = 60;
const MS_PER_DAY = 86_400_000;

export function parseRepairDeadline(value: unknown, now: Date = new Date(), timezone = "America/Sao_Paulo"): Date {
  if (value === undefined || value === null || value === "") {
    throw new ReleaseError(400, "RELEASE_INVALID", "repair_deadline_invalid", "A repair deadline is required to release the vehicle for repair.");
  }
  const raw = typeof value === "string" ? value.trim() : value;
  let parsed = raw instanceof Date ? raw : new Date(raw as string);
  if (typeof raw === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw) && !Number.isNaN(parsed.getTime())) {
    parsed = parsed.toISOString().slice(0, 10) === raw ? endOfLocalDay(raw, timezone) : new Date(Number.NaN);
  }
  if (Number.isNaN(parsed.getTime())) {
    throw new ReleaseError(400, "RELEASE_INVALID", "repair_deadline_invalid", "repair_deadline must be a valid ISO date.");
  }
  // LOW-3 (critico): um prazo de reapresentação NO PASSADO é dado inválido (repairOverdue já no ato) — 400 (mesma
  // classe do ausente/malformado), antes de checar o teto legal.
  if (parsed.getTime() <= now.getTime()) {
    throw new ReleaseError(400, "RELEASE_INVALID", "repair_deadline_invalid", "repair_deadline must be a future date.");
  }
  const today = new Date(`${localDateStr(now, timezone)}T00:00:00Z`);
  const lastDay = new Date(today.getTime() + REPAIR_REPRESENTATION_MAX_DAYS * MS_PER_DAY).toISOString().slice(0, 10);
  if (localDateStr(parsed, timezone) > lastDay) {
    throw new ReleaseError(422, "RELEASE_INVALID", "repair_deadline_invalid", `repair_deadline must be within ${REPAIR_REPRESENTATION_MAX_DAYS} days (art. 23 §1º).`);
  }
  return parsed;
}

// Código do requisito do checklist (SNAPSHOT). Alfanumérico + underscore, curto.
export function parseRequirementCode(value: unknown): string {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!normalized) {
    throw new ReleaseError(422, "RELEASE_INVALID", "code_required", "A requirement code is required.");
  }
  if (normalized.length > 60 || !/^[A-Z0-9_]+$/.test(normalized)) {
    throw new ReleaseError(400, "RELEASE_INVALID", "invalid_code", "code must be up to 60 chars [A-Z0-9_].");
  }
  return normalized;
}

// Flag booleana explícita (satisfied). Default true (o operador marca "cumprido"); false só se enviado.
export function parseSatisfied(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return true;
  if (typeof value === "boolean") return value;
  const normalized = String(value).trim().toLowerCase();
  if (["true", "1", "yes", "sim"].includes(normalized)) return true;
  if (["false", "0", "no", "nao", "não"].includes(normalized)) return false;
  throw new ReleaseError(400, "RELEASE_INVALID", "invalid_boolean", "satisfied must be a boolean.");
}

// Máscara §2.8 da referência do ato p/ o payload da cadeia (nunca o valor bruto). Mostra só o sufixo curto.
export function maskAuthorityReference(reference: string | undefined): string | null {
  if (!reference) return null;
  const trimmed = reference.trim();
  if (trimmed.length <= 4) return "…";
  return `…${trimmed.slice(-4)}`;
}
