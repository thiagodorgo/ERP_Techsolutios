// Ω5P PR-18a — validador do corpo do LOGIN público. Erro de FORMATO é genérico (400 BAD_REQUEST) e INDEPENDE da
// existência do username → não é oráculo. Limites apertados (corpo minúsculo) reduzem superfície de abuso.

import { AUTHORITY_CALL_SITUATIONS, type AuthorityCallSituation } from "./authority-removal-calls.types.js";

export class AuthorityPortalBadRequestError extends Error {
  constructor(message = "Invalid request.") {
    super(message);
    this.name = "AuthorityPortalBadRequestError";
  }
}

export type LoginRequest = {
  readonly username: string;
  readonly password: string;
  readonly challengeId: string;
  readonly solution: string;
};

function readString(record: Record<string, unknown>, key: string, max: number): string {
  const value = record[key];
  if (typeof value !== "string") throw new AuthorityPortalBadRequestError();
  const trimmed = key === "password" ? value : value.trim();
  if (trimmed.length === 0 || trimmed.length > max) throw new AuthorityPortalBadRequestError();
  return trimmed;
}

export function parseLoginRequest(body: Record<string, unknown>): LoginRequest {
  return {
    username: readString(body, "username", 64),
    password: readString(body, "password", 200),
    challengeId: readString(body, "challengeId", 128),
    solution: readString(body, "solution", 64),
  };
}

// ── B-LEG-M09-02 (aditivo) — paginação das filas (limit 1..100 default 20; offset ≥0 default 0) ───────────────
export type QueuePagination = {
  readonly limit: number;
  readonly offset: number;
};

function parseNonNegativeInt(value: unknown, max: number | undefined, fallback: number): number {
  if (value === undefined || value === null || value === "") return fallback;
  const raw = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isInteger(raw) || raw < 0 || (max !== undefined && raw > max)) {
    throw new AuthorityPortalBadRequestError();
  }
  return raw;
}

export function parseQueuePagination(query: Record<string, unknown>): QueuePagination {
  const limit = parseNonNegativeInt(query.limit, 100, 20);
  if (limit < 1) throw new AuthorityPortalBadRequestError();
  const offset = parseNonNegativeInt(query.offset, undefined, 0);
  return { limit, offset };
}

// B-LEG-M10-02a — filtro da lista de chamados; valor fora da lista é 400, nunca "todos".
export function parseCallSituation(value: unknown): AuthorityCallSituation | undefined {
  if (value === undefined || value === "") return undefined;
  const situation = AUTHORITY_CALL_SITUATIONS.find((item) => item === value);
  if (!situation) throw new AuthorityPortalBadRequestError();
  return situation;
}

// ── B-GRAVE-LOC-GATE-AUTORIDADE (aditivo) — corpo DO ACEITE do aviso de localização. Corpo EXATO {version: string}
// (chave única, não-vazia após trim). Extra/malformado ⇒ 400 — independe da sessão (não é oráculo).
export type LocationNoticeAcceptRequest = {
  readonly version: string;
};

export function parseLocationNoticeAcceptRequest(body: Record<string, unknown>): LocationNoticeAcceptRequest {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new AuthorityPortalBadRequestError();
  }
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== "version") {
    throw new AuthorityPortalBadRequestError();
  }
  const version = readString(body, "version", 128);
  return { version };
}
