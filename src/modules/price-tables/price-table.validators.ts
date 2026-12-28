import { type CreatePriceTableInput, PriceTableError, type PriceTableStatus, TARIFF_SCOPES, type TariffScope } from "./price-table.types.js";
import { VEHICLE_CATEGORIES, type VehicleCategory } from "../vehicle-types/vehicle-types.types.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STATUSES: readonly PriceTableStatus[] = ["draft", "published", "archived"];

export function assertNonEmptyString(value: unknown, field: string, maxLength = 160): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new PriceTableError(400, "PRICE_TABLE_INVALID", "required_field", `${field} is required.`);
  }
  if (normalized.length > maxLength) {
    throw new PriceTableError(400, "PRICE_TABLE_INVALID", "field_too_long", `${field} must be at most ${maxLength} characters.`);
  }
  return normalized;
}

export function optionalString(value: unknown): string | undefined {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || undefined;
}

export function parseName(value: unknown): string {
  return assertNonEmptyString(value, "name", 160);
}

export function parseOptionalDescription(value: unknown): string | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  if (normalized.length > 2000) {
    throw new PriceTableError(400, "PRICE_TABLE_INVALID", "invalid_description", "description must be at most 2000 characters.");
  }
  return normalized;
}

export function parseCurrency(value: unknown): string {
  const normalized = optionalString(value);
  if (normalized === undefined) return "BRL";
  if (!/^[A-Za-z]{3}$/.test(normalized)) {
    throw new PriceTableError(400, "PRICE_TABLE_INVALID", "invalid_currency", "currency must be a 3-letter ISO code.");
  }
  return normalized.toUpperCase();
}

export function parseOptionalVersion(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100000) {
    throw new PriceTableError(400, "PRICE_TABLE_INVALID", "invalid_version", "version must be an integer between 1 and 100000.");
  }
  return parsed;
}

export function parseOptionalDate(value: unknown, field: string): Date | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    throw new PriceTableError(400, "PRICE_TABLE_INVALID", `invalid_${field}`, `${field} must be a valid date.`);
  }
  return date;
}

export function parseOptionalCreationDate(value: unknown, field: "validFrom" | "validTo"): Date | undefined {
  const date = parseOptionalDate(value, field);
  if (!date) return undefined;

  // Conferir o dia informado antes de considerar o fuso do horário enviado.
  const calendarDay = /^(\d{4}-\d{2}-\d{2})(?=$|[Tt ])/.exec(String(value).trim())?.[1];
  const midnight = new Date(`${calendarDay}T00:00:00.000Z`);
  if (Number.isNaN(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== calendarDay) {
    throw new PriceTableError(400, "PRICE_TABLE_INVALID", `invalid_${field}`, `${field} must be a valid date.`);
  }
  return date;
}

export function requireCreationValidFrom(value: unknown): Date {
  const validFrom = parseOptionalCreationDate(optionalString(value), "validFrom");
  if (!validFrom) {
    throw new PriceTableError(400, "PRICE_TABLE_INVALID", "required_field", "validFrom is required.");
  }
  return validFrom;
}

export function parseOptionalStatus(value: unknown): PriceTableStatus | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  if (!STATUSES.includes(normalized as PriceTableStatus)) {
    throw new PriceTableError(400, "PRICE_TABLE_INVALID", "invalid_status", `status must be one of: ${STATUSES.join(", ")}.`);
  }
  return normalized as PriceTableStatus;
}

// Ω5P PR-03 (D-Ω5P-TAR-02) — scope app-validado no MESMO enum de JurisdictionProfile.scope. Ausente = NULL
// (curinga). Inválido → 400. Belt-and-suspenders com a coluna nullable (sem enum-CHECK no banco, padrão FASE0).
export function parseOptionalScope(value: unknown): TariffScope | undefined {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!normalized) return undefined;
  if (!TARIFF_SCOPES.includes(normalized as TariffScope)) {
    throw new PriceTableError(400, "PRICE_TABLE_INVALID", "invalid_scope", `scope must be one of: ${TARIFF_SCOPES.join(", ")}.`);
  }
  return normalized as TariffScope;
}

export function requireCreationScope(value: unknown): TariffScope {
  const scope = parseOptionalScope(value);
  if (!scope) {
    throw new PriceTableError(400, "PRICE_TABLE_INVALID", "required_field", "scope is required.");
  }
  return scope;
}

// B-LEG-M12-06 (D-MIG-TIPOS-VEICULO-A-E-B) — vehicle_category deixa de ser string livre e passa a validar
// contra as categorias FIXAS do ERP (MOTORCYCLE|CAR|TRUCK), a fonte única do domínio. Normaliza para o
// app-code em maiúsculas; inválido → 400; ausente = NULL (curinga vale-para-todas-as-categorias).
// Nota (conflito registrado no diário, não resolvido em silêncio): a D-Ω5P-TAR-05 (app-code SEM
// hardcode/enum-CHECK) era o comportamento anterior; A+B é mais nova e específica da migração e prevalece
// aqui por decisão do dono.
export function parseOptionalVehicleCategory(value: unknown): VehicleCategory | undefined {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!normalized) return undefined;
  if (!(VEHICLE_CATEGORIES as readonly string[]).includes(normalized)) {
    throw new PriceTableError(400, "PRICE_TABLE_INVALID", "invalid_vehicle_category", `vehicleCategory must be one of: ${VEHICLE_CATEGORIES.join(", ")}.`);
  }
  return normalized as VehicleCategory;
}

export function readOptionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new PriceTableError(400, "PRICE_TABLE_INVALID", "invalid_boolean", "isActive must be a boolean.");
}

export function parseRequiredUuid(value: unknown, field: string): string {
  const normalized = assertNonEmptyString(value, field);
  if (!uuidPattern.test(normalized)) {
    throw new PriceTableError(400, "PRICE_TABLE_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return normalized;
}

export function parseLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return 20;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new PriceTableError(400, "PRICE_TABLE_FILTER_INVALID", "invalid_limit", "limit must be between 1 and 100.");
  }
  return parsed;
}

export function parseOffset(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new PriceTableError(400, "PRICE_TABLE_FILTER_INVALID", "invalid_offset", "offset must be greater than or equal to zero.");
  }
  return parsed;
}

export function parseOptionalSearch(value: unknown): string | undefined {
  const search = optionalString(value);
  if (!search) return undefined;
  return search.slice(0, 120);
}

export function parsePriceTableCreation(
  actor: { readonly tenantId: string; readonly userId?: string },
  body: Readonly<Record<string, unknown>>,
  branchId: string | undefined,
  options?: { readonly requireCreationCriteria: true },
): CreatePriceTableInput {
  const validFrom = body.valid_from ?? body.validFrom;
  const validTo = body.valid_to ?? body.validTo;
  return {
    tenantId: actor.tenantId,
    name: parseName(body.name),
    description: parseOptionalDescription(body.description),
    currency: parseCurrency(body.currency),
    version: parseOptionalVersion(body.version) ?? 1,
    validFrom: options?.requireCreationCriteria ? requireCreationValidFrom(validFrom) : parseOptionalDate(validFrom, "validFrom"),
    validTo: options?.requireCreationCriteria ? parseOptionalCreationDate(validTo, "validTo") : parseOptionalDate(validTo, "validTo"),
    scope: options?.requireCreationCriteria ? requireCreationScope(body.scope) : parseOptionalScope(body.scope),
    vehicleCategory: parseOptionalVehicleCategory(body.vehicle_category ?? body.vehicleCategory),
    branchId,
    // Nova tabela sempre nasce em rascunho (RN-CAD-008); publica-se depois via PATCH status.
    status: "draft",
    isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
    createdBy: actor.userId,
    updatedBy: actor.userId,
  };
}
