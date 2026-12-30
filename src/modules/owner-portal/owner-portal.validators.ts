import { ImpoundPaymentError, type PublicPaymentAction } from "../impound-payments/impound-payment.types.js";
import { assertPublicPaymentAtSight, parseClientActionId } from "../impound-payments/impound-payment.validators.js";
import { isValidCnpj, isValidCpf } from "../parties/party.validators.js";
import type { OwnerPortalPayer } from "./owner-portal.party.types.js";

// Ω5P PR-16 — validação dos corpos do owner-portal. Erros de FORMATO (400 genérico) NÃO são oráculo de
// enumeração (independem da existência da placa). Placa e documento do proprietário são obrigatórios.

export class OwnerPortalBadRequestError extends Error {
  constructor(readonly reason: string, message: string) {
    super(message);
    this.name = "OwnerPortalBadRequestError";
  }
}

type RawRecord = Record<string, unknown>;

function requireString(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string") {
    throw new OwnerPortalBadRequestError("invalid_field", `${field} é obrigatório.`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    throw new OwnerPortalBadRequestError("invalid_field", `${field} é inválido.`);
  }
  return trimmed;
}

export type LookupRequest = {
  readonly plate: string;
  readonly ownerDocument: string;
  readonly challengeId: string;
  readonly solution: string;
};

// Ω5P PR-17 — nota OPCIONAL da solicitação de liberação. Sanitiza (descarta caracteres de controle), colapsa
// espaços em branco em um só espaço e LIMITA a 500 chars. NUNCA exige/aceita dado pessoal — é texto livre curto.
// Ausente/vazia → undefined (a nota é opcional). O corpo NUNCA carrega processId (o backend o ignora — o processId
// vem SEMPRE da sessão JWE). Comprimento excedido → 400 genérico (não é oráculo: independe da existência do processo).
export function parseReleaseRequestNote(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") {
    throw new OwnerPortalBadRequestError("invalid_field", "Nota é inválida.");
  }
  // Descarta caracteres de controle (0x00–0x1F e 0x7F) sem regex de control-char; depois colapsa espaços.
  const stripped = Array.from(value)
    .filter((char) => {
      const code = char.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
    .join("");
  const sanitized = stripped.replace(/\s+/g, " ").trim();
  if (sanitized.length === 0) return undefined;
  if (sanitized.length > 500) {
    throw new OwnerPortalBadRequestError("invalid_field", "Nota é inválida.");
  }
  return sanitized;
}

const LOOKUP_FIELDS = new Set(["plate", "ownerDocument", "challengeId", "solution"]);

export function normalizeOwnerDocument(value: string): string {
  // CPF e CNPJ têm só dígitos em Party.document_key. Preserve zeros à esquerda.
  return value.replace(/\D/g, "");
}

export function parseLookupRequest(body: RawRecord): LookupRequest {
  if (Object.keys(body).some((field) => !LOOKUP_FIELDS.has(field))) {
    throw new OwnerPortalBadRequestError("invalid_field", "Campo de consulta inválido.");
  }
  const ownerDocument = requireString(body.ownerDocument, "documento do proprietário", 20);
  if (normalizeOwnerDocument(ownerDocument).length === 0) {
    throw new OwnerPortalBadRequestError("invalid_field", "Documento do proprietário inválido.");
  }
  return {
    plate: requireString(body.plate, "placa", 16),
    ownerDocument,
    challengeId: requireString(body.challengeId, "challengeId", 64),
    // A solução do PoW continua aceitando inteiro serializado como string ou número.
    solution: requireString(
      typeof body.solution === "number" ? String(body.solution) : body.solution,
      "solution",
      64,
    ),
  };
}

const PAYER_FIELDS = new Set([
  "payerName", "payerDocument", "phone", "postalCode", "street", "number",
  "complement", "neighborhood", "city", "state",
]);

const BRAZILIAN_STATES = new Set(
  "AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO".split(" "),
);

export function parsePayerRequest(body: unknown): OwnerPortalPayer {
  const invalid = () => new OwnerPortalBadRequestError("invalid_field", "Dados do pagador inválidos.");
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw invalid();
  const fields = body as RawRecord;
  if (Object.keys(fields).some((field) => !PAYER_FIELDS.has(field))) throw invalid();

  const displayName = requireString(fields.payerName, "payerName", 120).replace(/\s+/g, " ");
  const document = requireString(fields.payerDocument, "payerDocument", 18);
  const documentKey = normalizeOwnerDocument(document);
  const documentType = documentKey.length === 11 ? "CPF" : "CNPJ";
  if (displayName.length < 3 || !/^[\d./-]+$/.test(document)
    || !(documentType === "CPF" ? isValidCpf(documentKey) : isValidCnpj(documentKey))) throw invalid();

  const phoneText = requireString(fields.phone, "phone", 24);
  const postalCodeText = requireString(fields.postalCode, "postalCode", 9);
  const phone = normalizeOwnerDocument(phoneText);
  const postalCode = normalizeOwnerDocument(postalCodeText);
  const state = requireString(fields.state, "state", 2).toUpperCase();
  if (!/^[\d()+\s-]+$/.test(phoneText) || !/^\d{10,13}$/.test(phone)
    || !/^\d{5}-?\d{3}$/.test(postalCodeText) || !BRAZILIAN_STATES.has(state)) throw invalid();

  const complement = fields.complement === undefined
    || (typeof fields.complement === "string" && fields.complement.trim() === "")
    ? undefined
    : requireString(fields.complement, "complement", 120);
  return {
    displayName,
    documentType,
    documentKey,
    contact: {
      kind: "ADDRESS",
      source: "portal",
      phone,
      postalCode,
      street: requireString(fields.street, "street", 160),
      number: requireString(fields.number, "number", 32),
      ...(complement ? { complement } : {}),
      neighborhood: requireString(fields.neighborhood, "neighborhood", 120),
      city: requireString(fields.city, "city", 120),
      state,
    },
  };
}

export function parseOwnerPaymentAction(body: unknown): PublicPaymentAction {
  const invalid = () => new OwnerPortalBadRequestError("invalid_field", "Dados da intenção de pagamento inválidos.");
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw invalid();
  const fields = body as RawRecord;
  const keys = Object.keys(fields);
  assertPublicPaymentAtSight(fields);
  if (keys.length !== 2 || keys.some(key => key !== "method" && key !== "client_action_id")) throw invalid();
  const { method, client_action_id } = fields;
  if (method !== "pix" && method !== "credit_card") throw invalid();

  let clientActionId: string | undefined;
  try {
    clientActionId = parseClientActionId(client_action_id);
  } catch (error) {
    if (error instanceof ImpoundPaymentError && error.reason === "client_action_id_invalid") throw invalid();
    throw error;
  }
  if (!clientActionId) throw invalid();
  return { method, clientActionId };
}
