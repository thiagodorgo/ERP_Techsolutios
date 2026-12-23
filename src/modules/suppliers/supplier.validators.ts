import { SupplierError } from "./supplier.types.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Formato básico de e-mail (uma checagem estrutural, não RFC completa).
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function assertNonEmptyString(value: unknown, field: string, maxLength = 160): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new SupplierError(400, "SUPPLIER_INVALID", "required_field", `${field} is required.`);
  }
  if (normalized.length > maxLength) {
    throw new SupplierError(400, "SUPPLIER_INVALID", "field_too_long", `${field} must be at most ${maxLength} characters.`);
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

function parseOptionalBounded(value: unknown, field: string, maxLength: number): string | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  if (normalized.length > maxLength) {
    throw new SupplierError(400, "SUPPLIER_INVALID", `invalid_${field}`, `${field} must be at most ${maxLength} characters.`);
  }
  return normalized;
}

export function parseOptionalDocument(value: unknown): string | undefined {
  return parseOptionalBounded(value, "document", 20);
}

export function parseOptionalEmail(value: unknown): string | undefined {
  const normalized = parseOptionalBounded(value, "email", 160);
  if (normalized === undefined) return undefined;
  if (!emailPattern.test(normalized)) {
    throw new SupplierError(400, "SUPPLIER_INVALID", "invalid_email", "email must be a valid email address.");
  }
  return normalized.toLowerCase();
}

export function parseOptionalPhone(value: unknown): string | undefined {
  return parseOptionalBounded(value, "phone", 40);
}

export function parseOptionalAddress(value: unknown): string | undefined {
  return parseOptionalBounded(value, "address", 300);
}

export function parseOptionalCategory(value: unknown): string | undefined {
  return parseOptionalBounded(value, "category", 80);
}

export function parseOptionalNotes(value: unknown): string | undefined {
  return parseOptionalBounded(value, "notes", 2000);
}

// B-FROTA-COMPRAS fatia (a) — campos da oficina. A flag presente tem de ser booleana; a lista de
// especialidades presente tem de ser array de textos (aparados, não vazios, ≤80), sem duplicata por caixa
// e com no máximo 20 itens. Ausência é omissão (quem decide o padrão é o serviço).
const MAX_WORKSHOP_SPECIALTIES = 20;
const MAX_WORKSHOP_SPECIALTY_LENGTH = 80;

export function parseWorkshopFlag(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  throw new SupplierError(400, "SUPPLIER_INVALID", "invalid_boolean", "isWorkshop must be a boolean.");
}

export function parseWorkshopSpecialties(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_WORKSHOP_SPECIALTIES * 5) throw invalidWorkshopSpecialties();
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of value) {
    const normalized = typeof raw === "string" ? raw.trim() : "";
    if (!normalized || normalized.length > MAX_WORKSHOP_SPECIALTY_LENGTH) throw invalidWorkshopSpecialties();
    const key = normalized.toLocaleLowerCase("pt-BR");
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(normalized);
  }
  if (result.length > MAX_WORKSHOP_SPECIALTIES) throw invalidWorkshopSpecialties();
  return result;
}

function invalidWorkshopSpecialties(): SupplierError {
  return new SupplierError(
    400,
    "SUPPLIER_INVALID",
    "invalid_workshop_specialties",
    `workshopSpecialties must be a list of up to ${MAX_WORKSHOP_SPECIALTIES} non-empty texts (max ${MAX_WORKSHOP_SPECIALTY_LENGTH} characters each).`,
  );
}

// Status é texto livre curto (≤40); default "active". Soft-delete usa is_active=false.
export function parseOptionalStatus(value: unknown): string | undefined {
  return parseOptionalBounded(value, "status", 40);
}

export function readOptionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new SupplierError(400, "SUPPLIER_INVALID", "invalid_boolean", "isActive must be a boolean.");
}

export function parseRequiredUuid(value: unknown, field: string): string {
  const normalized = assertNonEmptyString(value, field);
  if (!uuidPattern.test(normalized)) {
    throw new SupplierError(400, "SUPPLIER_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return normalized;
}

export function parseLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return 20;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new SupplierError(400, "SUPPLIER_FILTER_INVALID", "invalid_limit", "limit must be between 1 and 100.");
  }
  return parsed;
}

export function parseOffset(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new SupplierError(400, "SUPPLIER_FILTER_INVALID", "invalid_offset", "offset must be greater than or equal to zero.");
  }
  return parsed;
}

export function parseOptionalSearch(value: unknown): string | undefined {
  const search = optionalString(value);
  if (!search) return undefined;
  return search.slice(0, 120);
}

// B-LEG-M09-03a-v — campo aditivo `accessScopes` de POST/PATCH /suppliers. Propriedade ausente é
// omissão; presente tem de ser array válido (null, objeto, string → 400). Cada item tem SOMENTE
// `type` (BRANCH|YARD|AUTHORITY) e `resourceId` UUID; duplicata por (tipo, UUID normalizado) → 400.
const ACCESS_SCOPE_ITEM_KEYS = new Set(["type", "resourceId"]);
const ACCESS_SCOPE_TYPES = new Set(["BRANCH", "YARD", "AUTHORITY"]);

export function readAccessScopesField(body: Record<string, unknown>): {
  readonly hasAccessScopes: boolean;
  readonly desired: readonly { readonly type: "BRANCH" | "YARD" | "AUTHORITY"; readonly resourceId: string }[];
} {
  const hasAccessScopes = Object.hasOwn(body, "accessScopes");
  if (!hasAccessScopes) return { hasAccessScopes, desired: [] };
  return { hasAccessScopes, desired: parseAccessScopes(body.accessScopes) };
}

export function parseAccessScopes(value: unknown) {
  if (!Array.isArray(value)) throw invalidAccessScopes();
  const seen = new Set<string>();
  return value.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalidAccessScopes();
    const item = raw as Record<string, unknown>;
    if (Object.keys(item).some((key) => !ACCESS_SCOPE_ITEM_KEYS.has(key))) throw invalidAccessScopes();
    if (typeof item.type !== "string" || !ACCESS_SCOPE_TYPES.has(item.type)) throw invalidAccessScopes();
    if (typeof item.resourceId !== "string" || !UUID_PATTERN.test(item.resourceId)) throw invalidAccessScopes();
    const resourceId = item.resourceId.toLowerCase();
    const key = `${item.type}:${resourceId}`;
    if (seen.has(key)) throw invalidAccessScopes();
    seen.add(key);
    return { type: item.type as "BRANCH" | "YARD" | "AUTHORITY", resourceId };
  });
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function invalidAccessScopes(): SupplierError {
  return new SupplierError(400, "SUPPLIER_INVALID", "invalid_access_scopes", "accessScopes must be a list of {type, resourceId}.");
}
