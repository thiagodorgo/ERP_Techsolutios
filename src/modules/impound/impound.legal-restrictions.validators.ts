import { ImpoundError, LEGAL_RESTRICTION_ORIGINS, LEGAL_RESTRICTION_TYPES,
  type LegalRestrictionOrigin, type LegalRestrictionType } from "./impound.types.js";

export function legalRestrictionType(value: unknown): LegalRestrictionType {
  if (typeof value !== "string" || !(LEGAL_RESTRICTION_TYPES as readonly string[]).includes(value)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_restriction_type", "Invalid restriction type.");
  }
  return value as LegalRestrictionType;
}

export function publicRestrictionOrigin(value: unknown): LegalRestrictionOrigin {
  const origin = value === undefined ? "MANUAL" : value;
  if (typeof origin !== "string" || !(LEGAL_RESTRICTION_ORIGINS as readonly string[]).includes(origin)
    || origin === "EXTERNAL_LOOKUP") {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_restriction_origin", "Invalid restriction origin.");
  }
  return origin as LegalRestrictionOrigin;
}

export function requiredRestrictedText(value: unknown, field: string, limit: number): string {
  if (typeof value !== "string" || value.trim().length < 1 || value.length > limit) {
    throw new ImpoundError(400, "IMPOUND_INVALID", `invalid_${field}`, `Invalid ${field}.`);
  }
  return value.trim();
}

export function optionalRestrictedText(value: unknown, field: string, limit: number): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return requiredRestrictedText(value, field, limit);
}

export function requiredRestrictionDate(value: unknown, field: string): Date {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", `invalid_${field}`, `Invalid ${field}.`);
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new ImpoundError(400, "IMPOUND_INVALID", `invalid_${field}`, `Invalid ${field}.`);
  }
  return date;
}

export function optionalNonnegativeDecimal(value: unknown, field: string, scale: number): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const text = String(value);
  if (!new RegExp(`^\\d{1,9}(?:\\.\\d{1,${scale}})?$`).test(text)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", `invalid_${field}`, `Invalid ${field}.`);
  }
  return text;
}
function present(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

function invalid(field: string, message: string): ImpoundError {
  return new ImpoundError(400, "IMPOUND_INVALID", "invalid_" + field, message);
}

export type LegalRestrictionDraft = {
  readonly type: LegalRestrictionType;
  readonly reason: string;
  readonly origin: LegalRestrictionOrigin;
  readonly validFrom: Date;
  readonly caseNumber?: string;
};

// B-LEG-M01-04a — POST de restrição. Encerramento não nasce pronto (é ato do PATCH); legacy_block_code é
// escrito só pela carga do M14 (A3 reforçado), nunca pela API manual; EXTERNAL_LOOKUP não é selecionável
// pelo cliente antes do bloco 13 (E4/A16) — o filtro vale aqui, no serviço e no repositório.
export function parseLegalRestrictionCreate(body: Record<string, unknown>): LegalRestrictionDraft {
  if (present(body.valid_to ?? body.validTo)) throw invalid("valid_to", "O encerramento é registrado por atualização.");
  if (present(body.closure_reason ?? body.closureReason)) throw invalid("closure_reason", "O motivo de baixa exige data de encerramento.");
  if (present(body.legacy_block_code ?? body.legacyBlockCode)) {
    throw invalid("legacy_block_code", "O código legado de bloqueio não é escriturável pela API.");
  }
  const type = legalRestrictionType(body.type);
  const reason = requiredRestrictedText(body.reason, "reason", 1000);
  const origin = publicRestrictionOrigin(body.origin);
  const validFrom = requiredRestrictionDate(body.valid_from ?? body.validFrom, "valid_from");
  const caseNumber = optionalRestrictedText(body.case_number ?? body.caseNumber, "case_number", 120);
  return { type, reason, origin, validFrom, ...(caseNumber === undefined ? {} : { caseNumber }) };
}

export type LegalRestrictionUpdateDraft = {
  readonly reason?: string;
  readonly validTo?: Date;
  readonly closureReason?: string;
};

// PATCH de restrição: correção de motivo e/ou baixa fundamentada (data + motivo). Tipo e origem são imutáveis
// pela superfície pública; nada de delete físico (§1.2).
export function parseLegalRestrictionUpdate(body: Record<string, unknown>): LegalRestrictionUpdateDraft {
  if (present(body.origin)) throw invalid("origin", "A origem da restrição é imutável.");
  if (present(body.type)) throw invalid("type", "O tipo da restrição é imutável.");
  if (present(body.legacy_block_code ?? body.legacyBlockCode)) {
    throw invalid("legacy_block_code", "O código legado de bloqueio não é escriturável pela API.");
  }
  const reason = present(body.reason) ? requiredRestrictedText(body.reason, "reason", 1000) : undefined;
  const hasValidTo = present(body.valid_to ?? body.validTo);
  const hasClosureReason = present(body.closure_reason ?? body.closureReason);
  if (hasClosureReason && !hasValidTo) throw invalid("closure_reason", "O motivo de baixa exige data de encerramento.");
  const validTo = hasValidTo ? requiredRestrictionDate(body.valid_to ?? body.validTo, "valid_to") : undefined;
  const closureReason = hasValidTo
    ? requiredRestrictedText(body.closure_reason ?? body.closureReason, "closure_reason", 500)
    : undefined;
  if (reason === undefined && validTo === undefined) throw invalid("body", "Nada para atualizar.");
  return {
    ...(reason === undefined ? {} : { reason }),
    ...(validTo === undefined ? {} : { validTo }),
    ...(closureReason === undefined ? {} : { closureReason }),
  };
}