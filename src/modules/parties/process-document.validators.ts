import { PartyError } from "./party.types.js";
import { optional, uuid } from "./party.validators.js";
import {
  EXIT_DOCUMENT_PATH_SEGMENTS,
  EXIT_DOCUMENT_TYPES,
  type ExitDocumentType,
  type ProcessDocumentPrintCursor,
} from "./process-document.types.js";

// B-LEG-M08-06 — parseamento do contrato HTTP dos documentos de saída (§4 do plano). Erro de corpo ou
// de query é 400 DOCUMENT_VALIDATION_ERROR com o nome do campo; as guardas de domínio são do serviço.
function invalid(field: string, message: string): never {
  throw new PartyError(400, "DOCUMENT_VALIDATION_ERROR", field, message);
}

export function parseDocumentType(raw: string): ExitDocumentType {
  const segment = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  const mapped = EXIT_DOCUMENT_PATH_SEGMENTS[segment];
  if (!mapped) {
    invalid("document_type", `document_type must be one of: ${Object.keys(EXIT_DOCUMENT_PATH_SEGMENTS).join(", ")}.`);
  }
  return mapped;
}

export function parsePartyId(raw: unknown): string | undefined {
  const value = optional(raw, "party_id");
  if (value === undefined) return undefined;
  if (!isUuid(value)) invalid("party_id", "party_id must be a UUID.");
  return value;
}

// party_id é OBRIGATÓRIO só na Autorização de Transporte (a pessoa vem do cadastro de transportadores
// autorizados, não de um papel do processo) — §3.4 do plano.
export function requirePartyId(documentType: ExitDocumentType, partyId: string | undefined): string {
  if (documentType === "TRANSPORT_AUTHORIZATION" && !partyId) {
    invalid("party_id", "party_id is required for the transport authorization.");
  }
  return partyId ?? "";
}

export const PRINT_LIST_DEFAULT_LIMIT = 20;
export const PRINT_LIST_MAX_LIMIT = 100;

export function parsePrintListQuery(query: Record<string, unknown>): { limit: number; before?: ProcessDocumentPrintCursor } {
  const rawLimit = optional(query.limit, "limit");
  let limit = PRINT_LIST_DEFAULT_LIMIT;
  if (rawLimit !== undefined) {
    const parsed = Number(rawLimit);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > PRINT_LIST_MAX_LIMIT) {
      invalid("limit", `limit must be an integer between 1 and ${PRINT_LIST_MAX_LIMIT}.`);
    }
    limit = parsed;
  }
  const rawBefore = optional(query.before, "before");
  if (rawBefore === undefined) return { limit };
  // NG-2 (junta do PR #828): cursor composto <printed_at>_<id>. O timestamp é ISO-8601 UTC com até 6
  // decimais (a precisão do timestamptz(6)); nem o ISO nem o UUID contêm "_", então o último separa os dois.
  const separator = rawBefore.lastIndexOf("_");
  if (separator <= 0 || separator === rawBefore.length - 1) {
    invalid("before", "before must be a composite cursor: <ISO-8601 UTC timestamp>_<print id>.");
  }
  const printedAt = rawBefore.slice(0, separator);
  const id = rawBefore.slice(separator + 1);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/.test(printedAt) || Number.isNaN(new Date(printedAt).getTime())) {
    invalid("before", "before must carry an ISO-8601 UTC timestamp with up to 6 decimal places.");
  }
  if (!isUuid(id)) invalid("before", "before must carry the print id (UUID) after the timestamp.");
  return { limit, before: { printedAt, id } };
}

export function isExitDocumentType(value: string): value is ExitDocumentType {
  return (EXIT_DOCUMENT_TYPES as readonly string[]).includes(value);
}

function isUuid(value: string): boolean {
  try {
    uuid(value, "party_id");
    return true;
  } catch {
    return false;
  }
}
