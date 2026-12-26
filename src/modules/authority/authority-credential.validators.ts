import { AuthorityCredentialError } from "./authority-credential.types.js";

// Ω5P PR-18a — validadores do PROVISIONAMENTO (console /api/v1). Erros são AuthorityCredentialError 400 genéricos
// (o provisionamento é superfície autenticada; a uniformidade anti-oráculo é do LOGIN, não daqui).

function badRequest(reason: string, message: string): never {
  throw new AuthorityCredentialError(400, "AUTHORITY_INVALID", reason, message);
}

// Nome do ÓRGÃO (white-label). Obrigatório, 2..200 chars após trim.
export function parseAuthorityName(value: unknown): string {
  if (typeof value !== "string") badRequest("authority_name_required", "authority_name is required.");
  const trimmed = (value as string).trim();
  if (trimmed.length < 2 || trimmed.length > 200) {
    badRequest("authority_name_invalid", "authority_name must be between 2 and 200 characters.");
  }
  return trimmed;
}

// Username de login. Obrigatório; após normalizar (minúsculas/trim), 3..64 chars do alfabeto [a-z0-9._-].
// Rejeita espaços e caracteres fora do conjunto (evita ambiguidade de normalização / injeção visual).
export function parseUsername(value: unknown): string {
  if (typeof value !== "string") badRequest("username_required", "username is required.");
  const normalized = (value as string).trim().toLowerCase();
  if (normalized.length < 3 || normalized.length > 64) {
    badRequest("username_invalid", "username must be between 3 and 64 characters.");
  }
  if (!/^[a-z0-9._-]+$/.test(normalized)) {
    badRequest("username_invalid", "username may contain only letters, digits and . _ - characters.");
  }
  return normalized;
}

// Senha OPCIONAL no provisionamento/rotação: se ausente, o serviço GERA uma aleatória e a devolve UMA vez. Se
// presente, exige 10..200 chars (mínimo defensável; a força real vem do scrypt + rate-limit + lockout).
export function parseOptionalPassword(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") badRequest("password_invalid", "password must be a string.");
  const password = value as string;
  if (password.length < 10 || password.length > 200) {
    badRequest("password_invalid", "password must be between 10 and 200 characters.");
  }
  return password;
}

// ── B-LEG-M10-01p (aditivo) — "pode lançar foto" (flag por credencial) ─────────────────────────────────────
// Cadastro: flag OPCIONAL. undefined (ausente ou null) → o SERVIÇO grava false (fail-closed); true/false passam;
// qualquer outro valor presente → 400 AUTHORITY_INVALID / can_upload_photos_invalid, antes de persistir.
export function parseCanUploadPhotos(value: unknown): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") badRequest("can_upload_photos_invalid", "can_upload_photos must be a boolean.");
  return value;
}

// Rota dedicada de troca: corpo exato { can_upload_photos: boolean } — booleano OBRIGATÓRIO (ligar/desligar é
// explícito; ausente/não booleano → 400). Mesmo code/reason do cadastro para superfície uniforme.
export function parseRequiredCanUploadPhotos(value: unknown): boolean {
  if (typeof value !== "boolean") badRequest("can_upload_photos_invalid", "can_upload_photos must be a boolean.");
  return value;
}

// ── B-LEG-M09-02 (aditivo) — campos do agente, vínculo de unidade e filtros da lista do console ────────────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Texto opcional curto (matrícula/cartão funcional): undefined = ausente (não muda); null = limpar.
export function parseOptionalShortText(value: unknown, max: number, reason: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") badRequest(reason, `${reason} must be a string or null.`);
  const trimmed = (value as string).trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > max) badRequest(reason, `${reason} must have at most ${max} characters.`);
  return trimmed;
}

// UUID opcional (authority_unit_id): undefined = ausente; null = desvincular (escopo do portal fica VAZIO).
export function parseOptionalUnitId(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") badRequest("authority_unit_id_invalid", "authority_unit_id must be a UUID or null.");
  const trimmed = (value as string).trim();
  if (!UUID_RE.test(trimmed)) badRequest("authority_unit_id_invalid", "authority_unit_id must be a UUID or null.");
  return trimmed;
}

export type AgentFields = {
  readonly registrationNumber?: string | null;
  readonly functionalCard?: string | null;
  readonly agentName?: string | null;
  readonly authorityUnitId?: string | null;
};

// Campos do agente no provisionamento/edição. Aceita snake_case e camelCase (padrão do módulo).
export function parseAgentFields(body: Record<string, unknown>): AgentFields {
  const fields: {
    registrationNumber?: string | null;
    functionalCard?: string | null;
    agentName?: string | null;
    authorityUnitId?: string | null;
  } = {};
  const registration = parseOptionalShortText(body.registration_number ?? body.registrationNumber, 50, "registration_number");
  if (registration !== undefined) fields.registrationNumber = registration;
  const card = parseOptionalShortText(body.functional_card ?? body.functionalCard, 50, "functional_card");
  if (card !== undefined) fields.functionalCard = card;
  const agentName = parseOptionalShortText(body.agent_name ?? body.agentName, 200, "agent_name");
  if (agentName !== undefined) fields.agentName = agentName;
  const unitId = parseOptionalUnitId(body.authority_unit_id ?? body.authorityUnitId);
  if (unitId !== undefined) fields.authorityUnitId = unitId;
  return fields;
}

export type AuthorityCredentialListQuery = {
  readonly status?: string;
  readonly authorityUnitId?: string;
};

// Filtros da lista do console (querystring): status ∈ AUTHORITY_CREDENTIAL_STATUSES; authority_unit_id UUID.
export function parseCredentialListQuery(query: Record<string, unknown>): AuthorityCredentialListQuery {
  const result: { status?: string; authorityUnitId?: string } = {};
  const status = query.status;
  if (status !== undefined && status !== "") {
    if (typeof status !== "string" || !["ACTIVE", "SUSPENDED", "REVOKED"].includes(status.trim().toUpperCase())) {
      badRequest("status_invalid", "status must be one of ACTIVE, SUSPENDED, REVOKED.");
    }
    result.status = status.trim().toUpperCase();
  }
  const unitId = query.authority_unit_id ?? query.authorityUnitId;
  if (unitId !== undefined && unitId !== "") {
    const parsed = parseOptionalUnitId(unitId);
    if (parsed) result.authorityUnitId = parsed;
  }
  return result;
}

// B-CRED-AUTORIDADE-LINK — campos obrigatórios do cadastro por link.
export function parseAuthorityUnitName(value: unknown): string {
  if (value == null || (typeof value === "string" && value.trim() === "")) badRequest("authority_unit_name_required", "authority_unit_name is required.");
  if (typeof value !== "string") badRequest("authority_unit_name_invalid", "authority_unit_name is invalid.");
  const name = value.trim();
  if (name.length < 2 || name.length > 200) badRequest("authority_unit_name_invalid", "authority_unit_name must be between 2 and 200 characters.");
  return name;
}

export function parseYardId(value: unknown): string {
  if (value == null || (typeof value === "string" && value.trim() === "")) badRequest("yard_id_required", "yard_id is required.");
  if (typeof value !== "string") badRequest("yard_id_invalid", "yard_id is invalid.");
  const id = value.trim();
  if (!UUID_RE.test(id)) badRequest("yard_id_invalid", "yard_id must be a UUID.");
  return id;
}

export function parseRequiredAgentPhone(value: unknown): string {
  if (value == null || (typeof value === "string" && value.trim() === "")) badRequest("agent_phone_required", "agent_phone is required.");
  if (typeof value !== "string") badRequest("agent_phone_invalid", "agent_phone is invalid.");
  if (!/^[0-9 ()+-]+$/.test(value)) badRequest("agent_phone_invalid", "agent_phone is invalid.");
  let digits = value.replace(/[ ()+-]/g, "");
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith("55")) digits = digits.slice(2);
  if ((!/^[1-9]\d{9,10}$/.test(digits) || Number(digits.slice(0, 2)) < 11) || (digits.length === 11 && digits[2] !== "9")) {
    badRequest("agent_phone_invalid", "agent_phone is invalid.");
  }
  return `+55${digits}`;
}

export function parseRequiredAgentEmail(value: unknown): string {
  if (value == null || (typeof value === "string" && value.trim() === "")) badRequest("agent_email_required", "agent_email is required.");
  if (typeof value !== "string") badRequest("agent_email_invalid", "agent_email is invalid.");
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^@\s\x00-\x1f\x7f-\x9f]+@[^@\s\x00-\x1f\x7f-\x9f.]+(?:\.[^@\s\x00-\x1f\x7f-\x9f.]+)+$/.test(email)) {
    badRequest("agent_email_invalid", "agent_email is invalid.");
  }
  return email;
}

export function rejectLegacyCreateFields(body: Record<string, unknown>): void {
  if (Object.hasOwn(body, "password")) badRequest("password_not_allowed", "password is not allowed.");
  if (Object.hasOwn(body, "authority_unit_id") || Object.hasOwn(body, "authorityUnitId")) {
    badRequest("authority_unit_id_not_allowed", "authority_unit_id is not allowed.");
  }
}
