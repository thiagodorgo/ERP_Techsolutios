import type { ChargeServiceEntry, ConfigurableYard, FiscalConfiguration, FiscalStatus, IssuerSetting, ServiceClassification, TaxRule, YardChargeLinks } from "./fiscal-configuration.types";

// Resposta fora do contrato é ERRO, nunca lista vazia: vazio diria "nada cadastrado" quando a leitura falhou.
export class FiscalConfigurationContractError extends Error {
  constructor() {
    super("fiscal_configuration_contract");
    this.name = "FiscalConfigurationContractError";
  }
}

/** O servidor não devolveu a parte de quem configura: para ele, este usuário não configura. */
export class FiscalConfigurationForbiddenError extends Error {
  constructor() {
    super("fiscal_configuration_forbidden");
    this.name = "FiscalConfigurationForbiddenError";
  }
}

type Raw = Record<string, unknown>;

function record(value: unknown): Raw {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new FiscalConfigurationContractError();
  return value as Raw;
}
function list(value: unknown): readonly Raw[] {
  if (!Array.isArray(value)) throw new FiscalConfigurationContractError();
  return value.map(record);
}
function id(value: unknown): string {
  if (typeof value !== "string" || !value) throw new FiscalConfigurationContractError();
  return value;
}
const optional = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T {
  if (!allowed.includes(value as T)) throw new FiscalConfigurationContractError();
  return value as T;
}

const STATUSES: readonly FiscalStatus[] = ["DRAFT", "ACTIVE", "RETIRED"];
const common = (item: Raw) => ({
  id: id(item.id),
  status: oneOf(item.status, STATUSES),
  effectiveFrom: optional(item.effectiveFrom),
  effectiveTo: optional(item.effectiveTo),
  needsCompletion: item.needsCompletion === true,
});

type Capability = { readonly canRecordMunicipalEvidence: boolean; readonly canActivate: boolean };
const NO_CAPABILITY: Capability = { canRecordMunicipalEvidence: false, canActivate: false };

function classification(item: Raw, capability: Capability = NO_CAPABILITY): ServiceClassification {
  return {
    ...common(item),
    serviceCode: optional(item.serviceCode),
    description: optional(item.description),
    municipalServiceCode: optional(item.municipalServiceCode),
    serviceMunicipalityCode: optional(item.serviceMunicipalityCode),
    municipalSourceRef: optional(item.municipalSourceRef),
    branchId: optional(item.branchId),
    allBranches: item.allBranches === true,
    isCte: item.isCte === true,
    approvedAt: optional(item.approvedAt),
    ambiguous: item.ambiguous === true,
    ...capability,
  };
}

function taxRule(item: Raw): TaxRule {
  return {
    ...common(item),
    scopeType: oneOf(item.scopeType, ["GROUP", "YARD"]),
    taxLevel: oneOf(item.taxLevel, ["MUNICIPAL", "STATE", "FEDERAL"]),
    taxCode: optional(item.taxCode),
    ratePercent: typeof item.ratePercent === "number" ? String(item.ratePercent) : optional(item.ratePercent),
    regime: optional(item.regime),
    incidenceMunicipalityCode: optional(item.incidenceMunicipalityCode),
    source: optional(item.source),
    yardId: optional(item.yardId),
    economicGroupId: optional(item.economicGroupId),
    ambiguous: item.ambiguous === true,
  };
}

function issuer(item: Raw): IssuerSetting {
  return {
    ...common(item),
    scopeType: oneOf(item.scopeType, ["GROUP", "TENANT"]),
    issuerDocument: optional(item.issuerDocument),
    issuerMunicipalityCode: optional(item.issuerMunicipalityCode),
    economicGroupId: optional(item.economicGroupId),
  };
}

function yard(item: Raw): ConfigurableYard {
  return { id: id(item.id), name: optional(item.name) ?? "Pátio sem nome", branchId: optional(item.branchId), cityIbgeCode: optional(item.cityIbgeCode), active: item.active === true };
}

export function adaptFiscalConfiguration(response: unknown): FiscalConfiguration {
  const data = record(record(response).data);
  if (data.municipalConfiguration === undefined || data.municipalConfiguration === null) throw new FiscalConfigurationForbiddenError();
  const municipal = record(data.municipalConfiguration);
  const capabilities = new Map<string, Capability>(
    list(municipal.classifications).map((item) => [id(item.id), { canRecordMunicipalEvidence: item.canRecordMunicipalEvidence === true, canActivate: item.canActivate === true }]),
  );
  return {
    classifications: list(data.serviceClassifications).map((item) => classification(item, capabilities.get(id(item.id)))),
    taxRules: list(data.taxRules).map(taxRule),
    issuerSettings: list(data.issuerSettings).map(issuer),
    yards: list(municipal.configurableYards).map(yard),
  };
}

export function adaptYardChargeLinks(response: unknown, yardId: string): YardChargeLinks {
  const data = record(record(response).data);
  // Resposta de outro pátio nunca é desenhada como deste.
  if (id(record(data.yard).id) !== yardId) throw new FiscalConfigurationContractError();
  const entries = list(data.entries).map(
    (item): ChargeServiceEntry => ({
      kind: oneOf(item.kind, ["REMOVAL", "DAILY", "ADDITIONAL", "ADJUSTMENT"]),
      serviceCatalogId: optional(item.serviceCatalogId),
      serviceCatalogName: optional(item.serviceCatalogName),
      classificationId: optional(item.classificationId),
      status: oneOf(item.status, ["linked", "unlinked", "invalidated"]),
      reason: optional(item.reason),
      options: list(item.options).map((option) => classification(option)),
    }),
  );
  return { yardId, entries };
}
