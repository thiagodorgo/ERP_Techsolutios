import { parsePlate } from "../provider-vehicles/provider-vehicle.validators.js";
import { INVOICE_RECIPIENT_ROLES, RECIPIENT_RELATIONSHIPS, TRANSPORT_MODES, ReleaseError, type InvoiceRecipientRole, type RecipientRelationship, type TransportMode } from "./release.types.js";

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

// B-LEG-M01-06a — telefone do retirador (PII — §2.8: só na tabela de domínio). T-09: 8–11 dígitos, com
// máscara e +55 aceitos (o código do país é removido antes da contagem); letras ou curto → 422
// recipient_phone_invalid. Não-string → 422 (fail-closed).
export function parseRecipientPhone(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const normalized = typeof value === "string" ? value.trim() : "";
  const digits = normalized.replace(/\D/g, "");
  const national = digits.startsWith("55") && digits.length >= 10 ? digits.slice(2) : digits;
  if (!normalized || /[A-Za-z]/.test(normalized) || national.length < 8 || national.length > 11) {
    throw new ReleaseError(
      422,
      "RELEASE_INVALID",
      "recipient_phone_invalid",
      "recipient_phone must have 8 to 11 digits (mask and +55 accepted).",
    );
  }
  if (normalized.length > 20) {
    throw new ReleaseError(400, "RELEASE_INVALID", "field_too_long", "field must be at most 20 characters.");
  }
  return normalized;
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
// reparo. LIMITE LEGAL = 60 dias a partir de agora. Ausente/malformado → 400; > 60d → 422. O perfil não tem campo
// de override (exigiria migração — fora desta fatia). O reason é ÚNICO (repair_deadline_invalid), diferenciado
// pelo statusCode (400 vs 422); o guard re-checa a presença como 409 defensivo.
export const REPAIR_REPRESENTATION_MAX_DAYS = 60;
const MS_PER_DAY = 86_400_000;

export function parseRepairDeadline(value: unknown, now: Date = new Date()): Date {
  if (value === undefined || value === null || value === "") {
    throw new ReleaseError(400, "RELEASE_INVALID", "repair_deadline_invalid", "A repair deadline is required to release the vehicle for repair.");
  }
  const raw = typeof value === "string" ? value.trim() : value;
  const parsed = raw instanceof Date ? raw : new Date(raw as string);
  if (Number.isNaN(parsed.getTime())) {
    throw new ReleaseError(400, "RELEASE_INVALID", "repair_deadline_invalid", "repair_deadline must be a valid ISO date.");
  }
  // LOW-3 (critico): um prazo de reapresentação NO PASSADO é dado inválido (repairOverdue já no ato) — 400 (mesma
  // classe do ausente/malformado), antes de checar o teto legal.
  if (parsed.getTime() <= now.getTime()) {
    throw new ReleaseError(400, "RELEASE_INVALID", "repair_deadline_invalid", "repair_deadline must be a future date.");
  }
  const maxDeadline = now.getTime() + REPAIR_REPRESENTATION_MAX_DAYS * MS_PER_DAY;
  if (parsed.getTime() > maxDeadline) {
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
