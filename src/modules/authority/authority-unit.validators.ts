import {
  AUTHORITY_UNIT_KINDS,
  AuthorityUnitError,
  type AuthorityUnitKind,
} from "./authority-unit.types.js";

// B-LEG-M09-02 — validadores do CRUD de unidades da autoridade (console /api/v1, superfície autenticada).
// Erro de FORMATO é 400 com reason próprio (mesmo estilo de authority-credential.validators.ts); a
// uniformidade anti-oráculo é do LOGIN/portal, não daqui.

type RawRecord = Record<string, unknown>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function badRequest(reason: string, message: string): never {
  throw new AuthorityUnitError(400, "AUTHORITY_UNIT_INVALID", reason, message);
}

export function parseUnitIdParam(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string" || !UUID_RE.test(raw.trim())) {
    badRequest("unit_id_invalid", "unitId must be a UUID.");
  }
  return raw.trim();
}

export function parseReplaceUnitYards(body: unknown): { yardIds: string[]; defaultYardId?: string } {
  const { yardIds, defaultYardId } = (body ?? {}) as RawRecord;
  if (!Array.isArray(yardIds) || yardIds.length > 500 ||
      yardIds.some((id) => typeof id !== "string" || !UUID_RE.test(id)) ||
      (defaultYardId !== undefined && (typeof defaultYardId !== "string" || !UUID_RE.test(defaultYardId)))) {
    throw new AuthorityUnitError(422, "AUTHORITY_UNIT_YARDS_INVALID", "authority_unit_yards_invalid", "Informe pátios válidos da organização.");
  }
  const normalizedYards = (yardIds as string[]).map((id) => id.toLowerCase());
  if (new Set(normalizedYards).size !== normalizedYards.length) {
    throw new AuthorityUnitError(422, "AUTHORITY_UNIT_YARDS_INVALID", "authority_unit_yards_invalid", "Informe cada pátio uma única vez.");
  }
  return { yardIds: normalizedYards, ...(typeof defaultYardId === "string" ? { defaultYardId: defaultYardId.toLowerCase() } : {}) };
}

export function parseUnitName(value: unknown): string {
  if (typeof value !== "string") badRequest("name_required", "name is required.");
  const trimmed = (value as string).trim();
  if (trimmed.length < 2 || trimmed.length > 200) {
    badRequest("name_invalid", "name must be between 2 and 200 characters.");
  }
  return trimmed;
}

function parseKind(value: unknown): AuthorityUnitKind {
  if (typeof value !== "string") badRequest("kind_required", "kind is required.");
  const normalized = (value as string).trim().toUpperCase();
  if (!(AUTHORITY_UNIT_KINDS as readonly string[]).includes(normalized)) {
    badRequest("kind_invalid", `kind must be one of ${AUTHORITY_UNIT_KINDS.join(", ")}.`);
  }
  return normalized as AuthorityUnitKind;
}

// UUID opcional: undefined = campo ausente (não muda); null = desvincular. Formato inválido → 400.
function parseOptionalUuid(value: unknown, reason: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") badRequest(reason, `${reason} must be a UUID or null.`);
  const trimmed = (value as string).trim();
  if (!UUID_RE.test(trimmed)) badRequest(reason, `${reason} must be a UUID or null.`);
  return trimmed;
}

export type CreateAuthorityUnitBody = {
  readonly kind: AuthorityUnitKind;
  readonly name: string;
  readonly parentUnitId: string | null;
  readonly defaultYardId: string | null;
};

export function parseCreateUnitBody(body: RawRecord): CreateAuthorityUnitBody {
  return {
    kind: parseKind(body.kind),
    name: parseUnitName(body.name),
    parentUnitId: parseOptionalUuid(body.parent_unit_id ?? body.parentUnitId, "parent_unit_id") ?? null,
    defaultYardId: parseOptionalUuid(body.default_yard_id ?? body.defaultYardId, "default_yard_id") ?? null,
  };
}

export type UpdateAuthorityUnitBody = {
  readonly kind?: AuthorityUnitKind;
  readonly name?: string;
  readonly parentUnitId?: string | null;
  readonly defaultYardId?: string | null;
  readonly isActive?: boolean;
};

export function parseUpdateUnitBody(body: RawRecord): UpdateAuthorityUnitBody {
  const patch: {
    kind?: AuthorityUnitKind;
    name?: string;
    parentUnitId?: string | null;
    defaultYardId?: string | null;
    isActive?: boolean;
  } = {};
  if (body.kind !== undefined) patch.kind = parseKind(body.kind);
  if (body.name !== undefined) patch.name = parseUnitName(body.name);
  if ("parent_unit_id" in body || "parentUnitId" in body) {
    patch.parentUnitId = parseOptionalUuid(body.parent_unit_id ?? body.parentUnitId, "parent_unit_id") ?? null;
  }
  if ("default_yard_id" in body || "defaultYardId" in body) {
    patch.defaultYardId = parseOptionalUuid(body.default_yard_id ?? body.defaultYardId, "default_yard_id") ?? null;
  }
  if (body.is_active !== undefined || body.isActive !== undefined) {
    const raw = body.is_active ?? body.isActive;
    if (typeof raw !== "boolean") badRequest("is_active_invalid", "is_active must be a boolean.");
    patch.isActive = raw;
  }
  if (Object.keys(patch).length === 0) {
    badRequest("empty_update", "At least one field must be provided.");
  }
  return patch;
}

export type AuthorityUnitListQuery = {
  readonly kind?: AuthorityUnitKind;
  readonly isActive?: boolean;
  readonly parentUnitId?: string;
};

export function parseUnitListQuery(query: RawRecord): AuthorityUnitListQuery {
  const result: { kind?: AuthorityUnitKind; isActive?: boolean; parentUnitId?: string } = {};
  if (query.kind !== undefined && query.kind !== "") result.kind = parseKind(query.kind);
  if (query.is_active !== undefined && query.is_active !== "") {
    const raw = String(query.is_active).toLowerCase();
    if (raw !== "true" && raw !== "false") badRequest("is_active_invalid", "is_active must be a boolean.");
    result.isActive = raw === "true";
  }
  if (query.parent_unit_id !== undefined && query.parent_unit_id !== "") {
    const parsed = parseOptionalUuid(query.parent_unit_id, "parent_unit_id");
    if (parsed) result.parentUnitId = parsed;
  }
  return result;
}
