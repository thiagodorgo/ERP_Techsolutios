// B-LEG-M07-02a — validação do pedido de emissão e do tomador (plano §2): CPF/CNPJ válido para brasileiro,
// nome, rua, bairro, cidade, UF, CEP 8 dígitos, IBGE 7 dígitos; número vazio vira S/N. Ausência/invalidade
// retorna 422 com o NOME dos campos, nunca com eco de PII. Tomador estrangeiro (P1 sem resposta do dono):
// 422 e revisão fiscal, sem emitir.
import { isValidCnpj, isValidCpf } from "../parties/party.validators.js";
import type { ProcessPartyRole } from "../parties/process-party.types.js";
import { FISCAL_RECIPIENT_ROLES, FiscalDocumentError, type CTeIssueInput, type CTeMunicipality, type FiscalDocumentRecipient, type FiscalRecipientRole } from "./fiscal-document.types.js";

type Raw = Record<string, unknown>;

const CTE_IBGE = /^\d{7}$/;
const CTE_UFS = new Set(["AC", "AL", "AP", "AM", "BA", "CE", "DF", "ES", "GO", "MA", "MT", "MS", "MG", "PA", "PB", "PR", "PE", "PI", "RJ", "RN", "RS", "RO", "RR", "SC", "SP", "SE", "TO"]);

function parseCteMunicipality(value: unknown, field: "origin" | "destination"): CTeMunicipality {
  const raw = value && typeof value === "object" && !Array.isArray(value) ? value as Raw : {};
  const city = typeof raw.city === "string" ? raw.city.trim() : "";
  const uf = typeof raw.uf === "string" ? raw.uf.trim() : "";
  const ibge = typeof raw.ibge === "string" ? raw.ibge.trim() : "";
  for (const [name, valid] of [["city", city.length > 0 && city.length <= 160], ["uf", CTE_UFS.has(uf)], ["ibge", CTE_IBGE.test(ibge)]] as const) {
    if (!valid) throw new FiscalDocumentError(422, "INVALID_CTE_REQUEST", "cte_field_invalid", `${field}.${name} is missing or invalid.`);
  }
  return { city, uf, ibge };
}

function parseLastAuthorization(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value >= 2_147_483_647) {
    throw new FiscalDocumentError(422, "INVALID_CTE_REQUEST", "cte_last_authorization_invalid",
      "Informe o último número autorizado como inteiro válido.");
  }
  return value;
}

export function parseCteTransportConfirmationBody(body: unknown) {
  const raw = body && typeof body === "object" && !Array.isArray(body) ? body as Raw : {};
  const version = raw.expectedVersion;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0 || version >= 2_147_483_647) {
    throw new FiscalDocumentError(422, "INVALID_CTE_REQUEST", "cte_route_version_invalid", "Confira a versão atual do trajeto.");
  }
  return {
    expectedVersion: version,
    origin: parseCteMunicipality(raw.origin, "origin"),
    destination: parseCteMunicipality(raw.destination, "destination"),
  };
}

export function parseCteSequenceBody(body: unknown) {
  const raw = body && typeof body === "object" && !Array.isArray(body) ? body as Raw : {};
  const profileId = raw.profile_id;
  if (typeof profileId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(profileId)) {
    throw new FiscalDocumentError(422, "INVALID_CTE_REQUEST", "cte_sequence_profile_invalid",
      "Informe o perfil de CT-e.");
  }
  const confirmedLastNumber = parseLastAuthorization(raw.confirmed_last_number);
  return { profileId, confirmedLastNumber };
}

export function parseCteIssueBody(body: unknown): CTeIssueInput {
  const raw = body && typeof body === "object" && !Array.isArray(body) ? body as Raw : {};
  const role = raw.recipientRole;
  if (typeof role !== "string" || !(FISCAL_RECIPIENT_ROLES as readonly string[]).includes(role)) {
    throw new FiscalDocumentError(400, "INVALID_CTE_REQUEST", "invalid_enum", "recipientRole is invalid.");
  }
  const action = raw.client_action_id;
  if (typeof action !== "string" || action.trim().length < 8 || action.trim().length > 128) {
    throw new FiscalDocumentError(400, "INVALID_CTE_REQUEST", "client_action_id_required", "client_action_id is required (8..128 chars).");
  }
  if (raw.stateRegistration !== undefined && typeof raw.stateRegistration !== "string") {
    throw new FiscalDocumentError(422, "INVALID_CTE_REQUEST", "cte_field_invalid", "stateRegistration is invalid.");
  }
  const stateRegistration = raw.stateRegistration?.trim();
  return {
    recipientRole: role as FiscalRecipientRole,
    clientActionId: action.trim(),
    origin: parseCteMunicipality(raw.origin, "origin"),
    destination: parseCteMunicipality(raw.destination, "destination"),
    ...(stateRegistration ? { stateRegistration } : {}),
  };
}

// B-NFSE-TELA F5 (G-1) — `reissue` é a intenção explícita de emitir OUTRA nota para um serviço cuja última nota foi
// cancelada. Só o booleano `true` vale; ausente ou `false` é o pedido comum. Texto, número ou nulo: 400, nunca "quase sim".
export function parseNfseIssueBody(body: unknown): { recipientRole: FiscalRecipientRole; clientActionId: string; reissue: boolean } {
  const raw = (body ?? {}) as Raw;
  const roleValue = raw.recipientRole ?? raw.recipient_role;
  if (typeof roleValue !== "string" || !(FISCAL_RECIPIENT_ROLES as readonly string[]).includes(roleValue)) {
    throw new FiscalDocumentError(400, "INVALID_NFSE_REQUEST", "invalid_enum", "recipientRole is invalid.");
  }
  const clientActionId = raw.client_action_id ?? raw.clientActionId;
  if (typeof clientActionId !== "string" || clientActionId.trim().length < 8 || clientActionId.trim().length > 128) {
    throw new FiscalDocumentError(400, "INVALID_NFSE_REQUEST", "client_action_id_required", "client_action_id is required (8..128 chars).");
  }
  if (raw.reissue !== undefined && typeof raw.reissue !== "boolean") {
    throw new FiscalDocumentError(400, "INVALID_NFSE_REQUEST", "reissue_invalid", "reissue must be a boolean.");
  }
  // O resto do body é IGNORADO de propósito: dinheiro nunca vem do pedido (plano §2).
  return { recipientRole: roleValue as FiscalRecipientRole, clientActionId: clientActionId.trim(), reissue: raw.reissue === true };
}

export function parseNfseIssuePreview(query: Raw): ReturnType<typeof parseNfseIssueBody> | undefined {
  if (query.client_action_id === undefined && query.clientActionId === undefined
    && query.recipientRole === undefined && query.recipient_role === undefined && query.reissue === undefined) return undefined;
  if (query.reissue !== undefined && query.reissue !== "true" && query.reissue !== "false") {
    throw new FiscalDocumentError(400, "INVALID_NFSE_REQUEST", "reissue_invalid", "reissue must be true or false.");
  }
  return parseNfseIssueBody({ ...query, reissue: query.reissue === "true" });
}

export function parseFiscalCancelBody(body: unknown, maxReasonLength = 500): { clientActionId: string; reason: string } {
  const raw = body && typeof body === "object" && !Array.isArray(body) ? body as Raw : {};
  const clientActionId = raw.client_action_id ?? raw.clientActionId;
  if (typeof clientActionId !== "string" || clientActionId.trim().length < 8 || clientActionId.trim().length > 128) {
    throw new FiscalDocumentError(400, "INVALID_FISCAL_ACTION", "client_action_id_required", "client_action_id is required (8..128 chars).");
  }
  const reason = raw.reason;
  if (typeof reason !== "string" || !reason.trim() || reason.trim().length > maxReasonLength) {
    throw new FiscalDocumentError(422, "INVALID_FISCAL_ACTION", "cancel_reason_required", "A cancellation reason is required.");
  }
  return { clientActionId: clientActionId.trim(), reason: reason.trim() };
}

export function parseCteCancelBody(body: unknown): ReturnType<typeof parseFiscalCancelBody> {
  const parsed = parseFiscalCancelBody(body, Infinity);
  const length = Array.from(parsed.reason).length;
  if (length < 15 || length > 255) {
    throw new FiscalDocumentError(422, "INVALID_FISCAL_ACTION", "cte_cancel_reason_length",
      "Informe um motivo de cancelamento entre 15 e 255 caracteres.");
  }
  return parsed;
}

export function parseFiscalArchiveBody(body: unknown): { clientActionId: string } {
  const raw = body && typeof body === "object" && !Array.isArray(body) ? body as Raw : {};
  const clientActionId = raw.client_action_id ?? raw.clientActionId;
  if (typeof clientActionId !== "string" || clientActionId.trim().length < 8 || clientActionId.trim().length > 128) {
    throw new FiscalDocumentError(400, "INVALID_FISCAL_ACTION", "client_action_id_required", "client_action_id is required (8..128 chars).");
  }
  return { clientActionId: clientActionId.trim() };
}

function readRecipientAddress(snapshot: ProcessPartyRole["snapshot"]) {
  const address = snapshot.contacts.find((contact) => contact.kind === "ADDRESS");
  if (!address) return undefined;

  const complement = address.complement?.trim() ?? "";
  return {
    street: address.street?.trim() ?? "",
    // Número vazio ⇒ S/N (paridade com o velho, plano §2).
    number: address.number?.trim() || "S/N",
    ...(complement ? { complement } : {}),
    neighborhood: address.neighborhood?.trim() ?? "",
    city: address.city?.trim() ?? "",
    state: address.state?.trim() ?? "",
    postalCode: (address.postalCode ?? "").replace(/\D/g, ""),
    ibgeCode: (address.ibgeCode ?? "").replace(/\D/g, ""),
  };
}

export function collectRecipientGaps(role: ProcessPartyRole): { foreign: boolean; missing: string[] } {
  const { snapshot } = role;
  if (snapshot.documentType === "FOREIGN") {
    return { foreign: true, missing: [] };
  }

  const missing: string[] = [];
  if (typeof snapshot.displayName !== "string" || !snapshot.displayName.trim()) missing.push("displayName");

  const { documentType } = snapshot;
  const documentKey = snapshot.documentKey ?? "";
  const validDocument = (documentType === "CPF" && isValidCpf(documentKey))
    || (documentType === "CNPJ" && isValidCnpj(documentKey));
  if (!validDocument) missing.push("document");

  const address = readRecipientAddress(snapshot);
  if (!address) {
    missing.push("address");
  } else {
    if (!address.street) missing.push("street");
    if (!address.neighborhood) missing.push("neighborhood");
    if (!address.city) missing.push("city");
    if (!/^[A-Z]{2}$/.test(address.state)) missing.push("state");
    if (!/^\d{8}$/.test(address.postalCode)) missing.push("postalCode");
    if (!/^\d{7}$/.test(address.ibgeCode)) missing.push("ibgeCode");
  }

  return { foreign: false, missing };
}

type CteRecipientSnapshot = FiscalDocumentRecipient & {
  readonly phone: string;
  readonly stateRegistration?: string;
};
type CteRecipientInput = Pick<CTeIssueInput, "stateRegistration">;

export function buildRecipientFromRole(role: ProcessPartyRole): FiscalDocumentRecipient;
export function buildRecipientFromRole(role: ProcessPartyRole, cte: CteRecipientInput): CteRecipientSnapshot;
export function buildRecipientFromRole(
  role: ProcessPartyRole, cte?: CteRecipientInput,
): FiscalDocumentRecipient | CteRecipientSnapshot {
  const { foreign, missing } = collectRecipientGaps(role);
  if (foreign) {
    throw new FiscalDocumentError(422, "FISCAL_RECIPIENT_PENDING_REVIEW", "foreign_recipient_fiscal_review",
      cte ? "Foreign recipients require fiscal review before issuing a CT-e." : "Foreign recipients require fiscal review before issuing an NFS-e.");
  }

  const { snapshot } = role;
  const { documentType } = snapshot;
  const address = readRecipientAddress(snapshot);
  if (missing.length > 0 || !address || (documentType !== "CPF" && documentType !== "CNPJ")) {
    throw new FiscalDocumentError(422, "FISCAL_RECIPIENT_INCOMPLETE", "recipient_fields_missing", `Recipient fiscal data is missing or invalid: ${missing.join(", ")}.`);
  }

  const recipient: FiscalDocumentRecipient = {
    role: role.role as FiscalRecipientRole,
    partyId: role.partyId,
    displayName: snapshot.displayName.trim(),
    documentType,
    documentKey: snapshot.documentKey ?? "",
    ...address,
  };
  if (!cte) return recipient;

  if (!(FISCAL_RECIPIENT_ROLES as readonly string[]).includes(role.role)) {
    throw new FiscalDocumentError(422, "INVALID_CTE_REQUEST", "invalid_enum", "recipientRole is invalid.");
  }
  const phone = snapshot.contacts.find((contact) => contact.kind === "PHONE" && contact.phone?.trim())?.phone?.trim() ?? "";
  const needsStateRegistration = recipient.role === "OWNER" && recipient.documentType === "CNPJ";
  const stateRegistration = needsStateRegistration ? cte.stateRegistration?.trim() : undefined;
  if (!CTE_UFS.has(recipient.state)) missing.push("state");
  if (!phone) missing.push("phone");
  if (needsStateRegistration && !stateRegistration) missing.push("stateRegistration");
  if (missing.length) {
    throw new FiscalDocumentError(422, "FISCAL_RECIPIENT_INCOMPLETE", "recipient_fields_missing",
      `Recipient fiscal data is missing or invalid: ${missing.join(", ")}.`);
  }
  return { ...recipient, phone, ...(stateRegistration ? { stateRegistration } : {}) };
}
