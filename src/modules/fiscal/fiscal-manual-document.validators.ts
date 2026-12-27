import { fiscalMembershipDay } from "./fiscal-prisma.repository.js";
import { isIsoCalendarDate } from "./fiscal.validators.js";
import type {
  RegisterFiscalManualDocumentInput,
  VoidFiscalManualDocumentInput,
} from "./fiscal-manual-document.types.js";

type RegistrationContext = Pick<RegisterFiscalManualDocumentInput, "tenantId" | "processId" | "actorId" | "now">;
type RegistrationFields = Omit<RegisterFiscalManualDocumentInput, keyof RegistrationContext>;
type Registration = RegistrationContext & { [Field in keyof RegistrationFields]: unknown };
type NormalizedRegistration = RegisterFiscalManualDocumentInput & {
  readonly accessKey: string | null;
  readonly documentUrl: string | null;
  readonly notes: string | null;
};
type VoidContext = Omit<VoidFiscalManualDocumentInput, "reason" | "clientActionId">;

const control = /\p{Cc}|\p{Cf}/u;
const credentialQueryName = /^(token|key|senha|secret|api_key|authorization|credential)$/i;

class ManualFiscalValidationError extends Error {
  readonly code: "BAD_REQUEST" | "VALIDATION_ERROR";

  constructor(readonly statusCode: 400 | 422, readonly reason: string, readonly field: string) {
    super(field + " is invalid.");
    this.code = statusCode === 400 ? "BAD_REQUEST" : "VALIDATION_ERROR";
  }
}

function auditText(raw: unknown, minimum: number, maximum: number, field: "reason" | "justification"): string {
  const value = typeof raw === "string" ? raw.trim() : "";
  const length = Array.from(value).length;
  if (typeof raw !== "string" || length < minimum || length > maximum || control.test(value)) {
    const reason = field === "justification" ? "justification_required" : "void_reason_required";
    throw new ManualFiscalValidationError(422, reason, field);
  }
  if (/\p{Nd}{11}/u.test(value.replace(/[.\-/\p{Zs}]/gu, "")) || /@|http|www\./i.test(value)) {
    throw new ManualFiscalValidationError(422, "justification_sensitive", field);
  }
  return value;
}

function normalizeClientActionId(raw: unknown): string {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value.length < 8 || value.length > 128 || control.test(value)) {
    throw new ManualFiscalValidationError(400, "client_action_id_required", "client_action_id");
  }
  return value;
}

function validateAccessKey(accessKey: string): void {
  if (!/^[0-9]{44}$/.test(accessKey)) {
    throw new ManualFiscalValidationError(422, "access_key_invalid", "accessKey");
  }
  let sum = 0;
  for (let offset = 0; offset < 43; offset += 1) {
    sum += Number(accessKey[42 - offset]) * (2 + (offset % 8));
  }
  const remainder = sum % 11;
  if (Number(accessKey[43]) !== (remainder < 2 ? 0 : 11 - remainder)) {
    throw new ManualFiscalValidationError(422, "access_key_check_digit", "accessKey");
  }
}

function validateDocumentUrl(documentUrl: string): void {
  const authority = /^https:\/\/([^/?#]+)/.exec(documentUrl)?.[1];
  const url = URL.canParse(documentUrl) ? new URL(documentUrl) : undefined;
  if (!url || !authority || documentUrl.length > 2048 || !url.hostname.endsWith(".gov.br") ||
      control.test(documentUrl) || documentUrl.includes("\\")) {
    throw new ManualFiscalValidationError(422, "url_not_allowed", "documentUrl");
  }
  if (authority.includes("@") || [...url.searchParams.keys()].some((key) => credentialQueryName.test(key))) {
    throw new ManualFiscalValidationError(422, "credential_in_url", "documentUrl");
  }
}

function optionalText(value: unknown, reason: string, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new ManualFiscalValidationError(422, reason, field);
  return value.trim() || null;
}

export function normalizeFiscalManualRegistration(input: Registration): NormalizedRegistration {
  const clientActionId = normalizeClientActionId(input.clientActionId);
  const justification = auditText(input.justification, 10, 500, "justification");
  const { documentType, issueDate } = input;
  if (documentType !== "NFSE" && documentType !== "CTE") {
    throw new ManualFiscalValidationError(400, "invalid_enum", "documentType");
  }
  const documentNumber = typeof input.documentNumber === "string" ? input.documentNumber.trim() : "";
  if (!/^[0-9]{1,20}$/.test(documentNumber)) {
    throw new ManualFiscalValidationError(422, "document_number_invalid", "documentNumber");
  }
  if (typeof issueDate !== "string" || !isIsoCalendarDate(issueDate) || issueDate < "2000-01-01") {
    throw new ManualFiscalValidationError(422, "issue_date_invalid", "issueDate");
  }
  if (issueDate > fiscalMembershipDay(input.now).toISOString().slice(0, 10)) {
    throw new ManualFiscalValidationError(422, "issue_date_future", "issueDate");
  }
  const accessKey = optionalText(input.accessKey, "access_key_invalid", "accessKey")?.replace(/[.\p{Zs}]/gu, "") || null;
  const documentUrl = optionalText(input.documentUrl, "url_not_allowed", "documentUrl");
  if ((accessKey === null) === (documentUrl === null)) {
    throw new ManualFiscalValidationError(422, "key_or_url_required", "accessKey/documentUrl");
  }
  if (accessKey !== null) validateAccessKey(accessKey);
  if (documentUrl !== null) validateDocumentUrl(documentUrl);
  const notes = optionalText(input.notes, "notes_too_long", "notes");
  if (notes !== null && (Array.from(notes).length > 200 || control.test(notes))) {
    throw new ManualFiscalValidationError(422, "notes_too_long", "notes");
  }
  return { ...input, clientActionId, documentType, documentNumber, issueDate, accessKey, documentUrl, notes, justification };
}

export function normalizeFiscalManualVoid(input: { clientActionId: unknown; reason: unknown }): { clientActionId: string; reason: string } {
  return {
    clientActionId: normalizeClientActionId(input.clientActionId),
    reason: auditText(input.reason, 5, 200, "reason"),
  };
}

function fields(body: unknown): Record<string, unknown> {
  return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
}

export function parseFiscalManualRegistration(context: RegistrationContext, body: unknown): NormalizedRegistration {
  const raw = fields(body);
  return normalizeFiscalManualRegistration({
    ...context,
    clientActionId: raw.client_action_id,
    documentType: raw.documentType,
    documentNumber: raw.documentNumber,
    issueDate: raw.issueDate,
    accessKey: raw.accessKey,
    documentUrl: raw.documentUrl,
    notes: raw.notes,
    justification: raw.justification,
  });
}

export function parseFiscalManualVoid(context: VoidContext, body: unknown): VoidFiscalManualDocumentInput {
  const raw = fields(body);
  return { ...context, ...normalizeFiscalManualVoid({ clientActionId: raw.client_action_id, reason: raw.reason }) };
}
