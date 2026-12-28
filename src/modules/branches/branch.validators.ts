import { BRANCH_KINDS, LETTERHEAD_GEOMETRIES, TERM_TEMPLATES, BranchError, type BranchCompanyInput, type BranchKind, type LetterheadGeometry, type TermTemplate } from "./branch.types.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function assertNonEmptyString(value: unknown, field: string, maxLength = 160): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new BranchError(400, "BRANCH_INVALID", "required_field", `${field} is required.`);
  }
  if (normalized.length > maxLength) {
    throw new BranchError(400, "BRANCH_INVALID", "field_too_long", `${field} must be at most ${maxLength} characters.`);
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

export function parseCode(value: unknown): string {
  return assertNonEmptyString(value, "code", 40);
}

// Status é texto livre curto (≤40); default "active". Soft-delete = status "inactive".
export function parseOptionalStatus(value: unknown): string | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  if (normalized.length > 40) {
    throw new BranchError(400, "BRANCH_INVALID", "invalid_status", "status must be at most 40 characters.");
  }
  return normalized;
}

export function parseOptionalKind(value: unknown): BranchKind | undefined {
  const normalized = optionalString(value)?.toUpperCase();
  if (normalized === undefined) return undefined;
  if (!BRANCH_KINDS.includes(normalized as BranchKind)) {
    throw new BranchError(400, "BRANCH_INVALID", "invalid_kind", "kind must be FILIAL, SETOR or UOP.");
  }
  return normalized as BranchKind;
}

export function parseLetterheadGeometry(value: unknown): LetterheadGeometry | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  if (!LETTERHEAD_GEOMETRIES.includes(normalized as LetterheadGeometry)) {
    throw new BranchError(422, "BRANCH_INVALID", "invalid_letterhead_geometry", "letterhead_geometry is invalid.");
  }
  return normalized as LetterheadGeometry;
}

/** Ausente = `undefined` (criação usa o padrão, edição não muda). Qualquer outro valor fora da lista → 422. */
export function parseTermTemplate(value: unknown): TermTemplate | undefined {
  if (value === undefined) return undefined;
  if (!TERM_TEMPLATES.includes(value as TermTemplate)) {
    throw new BranchError(422, "BRANCH_INVALID", "invalid_term_template", "Escolha um modelo do termo de liberação da lista.");
  }
  return value as TermTemplate;
}

export function parseOptionalUuid(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return parseRequiredUuid(value, field);
}

export function parseNullableUuid(value: unknown, field: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return parseRequiredUuid(value, field);
}

export function parseRequiredUuid(value: unknown, field: string): string {
  const normalized = assertNonEmptyString(value, field);
  if (!uuidPattern.test(normalized)) {
    throw new BranchError(400, "BRANCH_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return normalized;
}

export function parseLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return 20;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new BranchError(400, "BRANCH_FILTER_INVALID", "invalid_limit", "limit must be between 1 and 100.");
  }
  return parsed;
}

export function parseOffset(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new BranchError(400, "BRANCH_FILTER_INVALID", "invalid_offset", "offset must be greater than or equal to zero.");
  }
  return parsed;
}

export function parseOptionalSearch(value: unknown): string | undefined {
  const search = optionalString(value);
  if (!search) return undefined;
  return search.slice(0, 120);
}


// ------------------------------------------------------------------------ B-LEG-M12-11 (dados da filial)

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UF = /^[A-Z]{2}$/;

/** Texto opcional: `undefined` = campo ausente (não mexe no PATCH), `null` = limpar, string = valor. */
export function parseOptionalCompanyText(value: unknown, field: string, max = 200): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw new BranchError(400, "BRANCH_INVALID", "invalid_field", `${field} must be text.`);
  const text = value.trim();
  if (text.length > max) throw new BranchError(400, "BRANCH_INVALID", "field_too_long", `${field} must be at most ${max} characters.`);
  return text === "" ? null : text;
}

export function parseOptionalCompanyEmail(value: unknown, field: string): string | null | undefined {
  const email = parseOptionalCompanyText(value, field, 254);
  if (email !== null && email !== undefined && !EMAIL.test(email)) {
    throw new BranchError(400, "BRANCH_INVALID", "invalid_field", `${field} is invalid.`);
  }
  return email;
}

export function parseOptionalPostalCode(value: unknown): string | null | undefined {
  const text = parseOptionalCompanyText(value, "postalCode", 9);
  if (text === null || text === undefined) return text;
  const digits = text.replace(/\D/g, "");
  if (digits.length !== 8) throw new BranchError(400, "BRANCH_INVALID", "invalid_field", "postalCode must have 8 digits.");
  return digits;
}

export function parseOptionalCityIbge(value: unknown): string | null | undefined {
  const text = parseOptionalCompanyText(value, "cityIbge", 7);
  if (text === null || text === undefined) return text;
  if (!/^\d{7}$/.test(text)) throw new BranchError(400, "BRANCH_INVALID", "invalid_field", "cityIbge must have 7 digits.");
  return text;
}

export function parseOptionalUf(value: unknown): string | null | undefined {
  const text = parseOptionalCompanyText(value, "state", 2);
  if (text === null || text === undefined) return text;
  const uf = text.toUpperCase();
  if (!UF.test(uf)) throw new BranchError(400, "BRANCH_INVALID", "invalid_field", "state must be a 2-letter UF.");
  return uf;
}

// B-LEG-M12-11b — CNPJ da empresa (filial): gravado com EXATOS 14 dígitos (sem máscara), com os dois
// dígitos verificadores validados (mod-11, pesos 5..2 / 6..2 — Anexo VI da IN RFB 1.863/2018). O
// backend é a autoridade final (CLAUDE.md Parte B §2 item 4): a UI mascara e pré-valida, quem decide
// é este parse. Sequências repetidas (11.111.111-11/11 etc.) passam no mod-11 e são recusadas aqui.
const CNPJ_REPEATED = /^(\d)\1{13}$/;

export function cnpjCheckDigit(digits: string, length: 12 | 13): number {
  const weights = length === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const sum = weights.reduce((total, weight, index) => total + weight * Number(digits[index]), 0);
  const rest = sum % 11;
  return rest < 2 ? 0 : 11 - rest;
}

export function isValidCnpj(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  if (digits.length !== 14 || CNPJ_REPEATED.test(digits)) return false;
  return Number(digits[12]) === cnpjCheckDigit(digits, 12) && Number(digits[13]) === cnpjCheckDigit(digits, 13);
}

/** Aceita com ou sem máscara ("12.345.678/0001-90" ou dígitos); devolve SOMENTE os 14 dígitos. */
export function parseOptionalCnpj(value: unknown): string | null | undefined {
  const text = parseOptionalCompanyText(value, "cnpj", 18);
  if (text === null || text === undefined) return text;
  if (!isValidCnpj(text)) {
    throw new BranchError(400, "BRANCH_INVALID", "invalid_field", "cnpj is invalid.");
  }
  return text.replace(/\D/g, "");
}

// B-CADASTROS-COMPLETOS (F12) — filial só nasce com CNPJ e endereço com CEP (`config/requisitos-de-criacao.json`).
export const FILIAL_ADDRESS_FIELDS = ["postalCode", "street", "city", "state"] as const;

export function filialCompanyRefusal(reason: "branch_company_document_required" | "branch_address_required"): BranchError {
  const message = reason === "branch_address_required"
    ? "A filial precisa do endereço com CEP, rua, cidade e UF."
    : "A filial precisa de um CNPJ válido.";
  return new BranchError(422, "BRANCH_INVALID", reason, message);
}

export function assertFilialCompanyComplete(company: BranchCompanyInput): void {
  if (!company.cnpj) throw filialCompanyRefusal("branch_company_document_required");
  if (FILIAL_ADDRESS_FIELDS.some((field) => !company[field])) throw filialCompanyRefusal("branch_address_required");
}

/** Cadastro antigo incompleto segue editável; o que já está preenchido não se apaga. */
export function assertFilialCompanyKept(current: BranchCompanyInput, changes: BranchCompanyInput): void {
  if (current.cnpj && changes.cnpj === null) throw filialCompanyRefusal("branch_company_document_required");
  if (FILIAL_ADDRESS_FIELDS.some((field) => current[field] && changes[field] === null)) {
    throw filialCompanyRefusal("branch_address_required");
  }
}

export function parseBranchCompanyInput(body: Record<string, unknown>): BranchCompanyInput {
  return {
    cnpj: parseOptionalCnpj(body.cnpj),
    tradeName: parseOptionalCompanyText(body.tradeName, "tradeName", 200),
    stateRegistration: parseOptionalCompanyText(body.stateRegistration, "stateRegistration", 40),
    phone: parseOptionalCompanyText(body.phone, "phone", 30),
    companyEmail: parseOptionalCompanyEmail(body.companyEmail, "companyEmail"),
    postalCode: parseOptionalPostalCode(body.postalCode),
    street: parseOptionalCompanyText(body.street, "street", 200),
    number: parseOptionalCompanyText(body.number, "number", 20),
    complement: parseOptionalCompanyText(body.complement, "complement", 120),
    district: parseOptionalCompanyText(body.district, "district", 120),
    city: parseOptionalCompanyText(body.city, "city", 120),
    cityIbge: parseOptionalCityIbge(body.cityIbge),
    state: parseOptionalUf(body.state),
    contactName: parseOptionalCompanyText(body.contactName, "contactName", 200),
    contactEmail: parseOptionalCompanyEmail(body.contactEmail, "contactEmail"),
    contactPhone: parseOptionalCompanyText(body.contactPhone, "contactPhone", 30),
    accountantName: parseOptionalCompanyText(body.accountantName, "accountantName", 200),
    accountantEmail: parseOptionalCompanyEmail(body.accountantEmail, "accountantEmail"),
    accountantPhone: parseOptionalCompanyText(body.accountantPhone, "accountantPhone", 30),
  };
}
