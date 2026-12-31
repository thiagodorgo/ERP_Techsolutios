import { FiscalError, type FiscalIssuerScope, type FiscalTaxLevel, type FiscalTaxScope } from "./fiscal.types.js";
import { PRIVATE_NFSE_CONTRACTS } from "./providers/private/private-nfse.contract.js";
import { parsePrivateNfseTaxProfile } from "./providers/private/private-nfse.profile.js";

type Raw = Record<string, unknown>;

export function parseServiceClassification(body: Raw) {
  const branchId = optionalUuid(body.branch_id ?? body.branchId, "branchId");
  const allBranches = optionalBoolean(body.all_branches ?? body.allBranches, "allBranches") ?? false;
  if ((!branchId && !allBranches) || (branchId && allBranches)) {
    throw new FiscalError(422, "FISCAL_CONFIGURATION_PENDING", "fiscal_scope_required", "Choose a branch or all branches.");
  }
  const effectiveFrom = requiredVigency(body.effective_from ?? body.effectiveFrom);
  const effectiveTo = optionalDate(body.effective_to ?? body.effectiveTo, "effectiveTo");
  validateDateRange(effectiveFrom, effectiveTo);
  return {
    branchId,
    allBranches,
    serviceCode: requiredText(body.service_code ?? body.serviceCode, "serviceCode", 80),
    nationalServiceCode: optionalText(body.national_service_code ?? body.nationalServiceCode, "nationalServiceCode", 80),
    municipalServiceCode: optionalText(body.municipal_service_code ?? body.municipalServiceCode, "municipalServiceCode", 80),
    cnaeCode: optionalText(body.cnae_code ?? body.cnaeCode, "cnaeCode", 20),
    description: requiredText(body.description, "description", 240),
    isWithheld: optionalBoolean(body.is_withheld ?? body.isWithheld, "isWithheld") ?? false,
    isCte: optionalBoolean(body.is_cte ?? body.isCte, "isCte") ?? false,
    effectiveFrom,
    effectiveTo,
  };
}

export function parseTaxRule(body: Raw) {
  const scopeType = requiredEnum(body.scope_type ?? body.scopeType, "scopeType", ["GROUP", "YARD"] as const);
  const taxLevel = requiredEnum(body.tax_level ?? body.taxLevel, "taxLevel", ["MUNICIPAL", "STATE", "FEDERAL"] as const);
  const economicGroupId = optionalUuid(body.economic_group_id ?? body.economicGroupId, "economicGroupId");
  const yardId = optionalUuid(body.yard_id ?? body.yardId, "yardId");
  if (scopeType === "GROUP" && (!economicGroupId || yardId)) invalid("scopeType", "group_scope_requires_only_group");
  if (scopeType === "YARD" && !yardId) invalid("scopeType", "yard_scope_requires_yard");
  if (taxLevel !== "MUNICIPAL" && scopeType !== "GROUP") invalid("taxLevel", "state_and_federal_are_group_only");
  const effectiveFrom = requiredVigency(body.effective_from ?? body.effectiveFrom);
  const effectiveTo = optionalDate(body.effective_to ?? body.effectiveTo, "effectiveTo");
  validateDateRange(effectiveFrom, effectiveTo);
  return {
    economicGroupId,
    yardId,
    supersedesRuleId: optionalUuid(body.supersedes_rule_id ?? body.supersedesRuleId, "supersedesRuleId"),
    scopeType: scopeType as FiscalTaxScope,
    taxLevel: taxLevel as FiscalTaxLevel,
    taxCode: requiredText(body.tax_code ?? body.taxCode, "taxCode", 40),
    ratePercent: requiredRate(body.rate_percent ?? body.ratePercent),
    regime: requiredText(body.regime, "regime", 40),
    incidenceMunicipalityCode: optionalDigits(body.incidence_municipality_code ?? body.incidenceMunicipalityCode, "incidenceMunicipalityCode", 7),
    effectiveFrom,
    effectiveTo,
    source: requiredSource(body.source),
  };
}

export function parseIssuerSetting(body: Raw) {
  const providerCode = requiredEnum(body.provider_code ?? body.providerCode ?? "NATIONAL", "providerCode", ["NATIONAL", "FOCUSNFE", "NFEIO", "PLUGNOTAS"] as const);
  const providerEnvironment = requiredEnum(body.provider_environment ?? body.providerEnvironment ?? "sandbox", "providerEnvironment", ["sandbox", "production"] as const);
  const expectedVersion = providerCode === "NATIONAL" ? "1.02" : PRIVATE_NFSE_CONTRACTS[providerCode];
  const providerContractVersion = optionalText(body.provider_contract_version ?? body.providerContractVersion, "providerContractVersion", 80) ?? expectedVersion;
  if (providerContractVersion !== expectedVersion) invalid("providerContractVersion", "unsupported_provider_contract");
  const providerEmitterId = optionalText(body.provider_emitter_id ?? body.providerEmitterId, "providerEmitterId", 160);
  if (providerEmitterId && !/^[a-zA-Z0-9_-]+$/.test(providerEmitterId)) invalid("providerEmitterId", "opaque_identifier_required");
  if (providerCode === "NFEIO" && !providerEmitterId) invalid("providerEmitterId", "provider_emitter_required");
  const providerRoute = requiredEnum(body.provider_route ?? body.providerRoute ?? (providerCode === "NATIONAL" ? "national" : "municipal"), "providerRoute", ["municipal", "national"] as const);
  const scopeType = requiredEnum(body.scope_type ?? body.scopeType, "scopeType", ["GROUP", "TENANT"] as const);
  const economicGroupId = optionalUuid(body.economic_group_id ?? body.economicGroupId, "economicGroupId");
  if ((scopeType === "GROUP") !== Boolean(economicGroupId)) invalid("scopeType", "group_scope_requires_group");
  const effectiveFrom = requiredVigency(body.effective_from ?? body.effectiveFrom);
  const effectiveTo = optionalDate(body.effective_to ?? body.effectiveTo, "effectiveTo");
  validateDateRange(effectiveFrom, effectiveTo);
  const dpsSeries = optionalText(body.dps_series ?? body.dpsSeries, "dpsSeries", 5);
  if (dpsSeries !== undefined && !/^\d{1,5}$/.test(dpsSeries)) invalid("dpsSeries", "one_to_five_digits_required");
  const credentialSecretRef = requiredText(body.credential_secret_ref ?? body.credentialSecretRef, "credentialSecretRef", 500);
  if (!credentialSecretRef.startsWith("secret://") && !credentialSecretRef.startsWith("arn:aws:secretsmanager:")) {
    invalid("credentialSecretRef", "secret_reference_required");
  }
  return {
    economicGroupId,
    providerCode, providerEnvironment, providerEmitterId, providerContractVersion, providerRoute,
    providerFiscalProfile: parsePrivateNfseTaxProfile(body.provider_fiscal_profile ?? body.providerFiscalProfile),
    supersedesSettingId: optionalUuid(body.supersedes_setting_id ?? body.supersedesSettingId, "supersedesSettingId"),
    scopeType: scopeType as FiscalIssuerScope,
    issuerDocument: requiredDigits(body.issuer_document ?? body.issuerDocument, "issuerDocument", 14),
    ...(dpsSeries === undefined ? {} : { dpsSeries: dpsSeries.padStart(5, "0") }),
    issuerMunicipalityCode: requiredDigits(body.issuer_municipality_code ?? body.issuerMunicipalityCode, "issuerMunicipalityCode", 7),
    credentialSecretRef,
    effectiveFrom,
    effectiveTo,
  };
}

function requiredVigency(value: unknown): string {
  const date = optionalDate(value, "effectiveFrom");
  if (!date) throw new FiscalError(422, "FISCAL_CONFIGURATION_PENDING", "fiscal_vigency_required", "An effective start date is required.");
  return date;
}

function requiredSource(value: unknown): string {
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
    throw new FiscalError(422, "FISCAL_CONFIGURATION_PENDING", "fiscal_source_required", "A tax rule source is required.");
  }
  return requiredText(value, "source", 240);
}

function requiredRate(value: unknown): string {
  const text = typeof value === "number" || typeof value === "string" ? String(value).trim() : "";
  if (!/^(?:100(?:\.0{1,6})?|\d{1,2}(?:\.\d{1,6})?)$/.test(text)) invalid("ratePercent", "invalid_rate");
  return text;
}

function requiredText(value: unknown, field: string, max: number): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.trim().length > max) invalid(field, "invalid_text");
  return value.trim();
}

function optionalText(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  return requiredText(value, field, max);
}

function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") invalid(field, "boolean_required");
  return value;
}

function requiredDigits(value: unknown, field: string, length: number): string {
  if (typeof value !== "string" || !new RegExp(`^[0-9]{${length}}$`).test(value)) invalid(field, `${length}_digits_required`);
  return value;
}

function optionalDigits(value: unknown, field: string, length: number): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return requiredDigits(value, field, length);
}

function optionalUuid(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) invalid(field, "uuid_required");
  return value;
}

function optionalDate(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !isIsoCalendarDate(value)) invalid(field, "date_required");
  return value;
}

export function isIsoCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function validateDateRange(from?: string, to?: string): void {
  if (from && to && to <= from) invalid("effectiveTo", "must_be_after_effective_from");
}

function requiredEnum<const T extends readonly string[]>(value: unknown, field: string, values: T): T[number] {
  if (typeof value !== "string" || !values.includes(value as T[number])) invalid(field, "invalid_enum");
  return value as T[number];
}

function invalid(field: string, reason: string): never {
  throw new FiscalError(400, "INVALID_FISCAL_CONFIGURATION", reason, `${field} is invalid.`);
}
