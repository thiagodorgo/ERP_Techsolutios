import type { FinancialAccountsApiContext } from "../accounts/financial-accounts.types";

// F19 — Configuração fiscal (Configurações → Financeiro). Espelha as respostas de `/fiscal/*`; capacidade é do servidor.
export type FiscalApiContext = FinancialAccountsApiContext;

export type FiscalStatus = "DRAFT" | "ACTIVE" | "RETIRED";
export type FiscalOption = { readonly id: string; readonly name: string };

type Common = {
  readonly id: string;
  readonly status: FiscalStatus;
  readonly effectiveFrom: string | null;
  readonly effectiveTo: string | null;
  readonly needsCompletion: boolean;
};

export type ServiceClassification = Common & {
  readonly serviceCode: string | null;
  readonly description: string | null;
  readonly municipalServiceCode: string | null;
  readonly serviceMunicipalityCode: string | null;
  readonly municipalSourceRef: string | null;
  readonly branchId: string | null;
  readonly allBranches: boolean;
  readonly isCte: boolean;
  readonly approvedAt: string | null;
  readonly ambiguous: boolean;
  /** Só o servidor diz: `false` quando ele não listou a classificação entre as que o ator pode alterar. */
  readonly canRecordMunicipalEvidence: boolean;
  readonly canActivate: boolean;
};

export type TaxRule = Common & {
  readonly scopeType: "GROUP" | "YARD";
  readonly taxLevel: "MUNICIPAL" | "STATE" | "FEDERAL";
  readonly taxCode: string | null;
  readonly ratePercent: string | null;
  readonly regime: string | null;
  readonly incidenceMunicipalityCode: string | null;
  readonly source: string | null;
  readonly yardId: string | null;
  readonly economicGroupId: string | null;
  readonly ambiguous: boolean;
};

export type IssuerSetting = Common & {
  readonly scopeType: "GROUP" | "TENANT";
  readonly issuerDocument: string | null;
  readonly issuerMunicipalityCode: string | null;
  readonly economicGroupId: string | null;
};

export type ConfigurableYard = {
  readonly id: string;
  readonly name: string;
  readonly branchId: string | null;
  readonly cityIbgeCode: string | null;
  readonly active: boolean;
};

export type FiscalConfiguration = {
  readonly classifications: readonly ServiceClassification[];
  readonly taxRules: readonly TaxRule[];
  readonly issuerSettings: readonly IssuerSetting[];
  readonly yards: readonly ConfigurableYard[];
};

export type ChargeKind = "REMOVAL" | "DAILY" | "ADDITIONAL" | "ADJUSTMENT";
export type LinkStatus = "linked" | "unlinked" | "invalidated";

export type ChargeServiceEntry = {
  readonly kind: ChargeKind;
  readonly serviceCatalogId: string | null;
  readonly serviceCatalogName: string | null;
  readonly classificationId: string | null;
  readonly status: LinkStatus;
  readonly reason: string | null;
  readonly options: readonly ServiceClassification[];
};

export type YardChargeLinks = { readonly yardId: string; readonly entries: readonly ChargeServiceEntry[] };

export type MunicipalEvidence = {
  readonly serviceMunicipalityCode: string;
  readonly municipalServiceCode: string;
  readonly municipalSourceRef: string;
};

export type FiscalRecordKind = "classification" | "rule" | "issuer";
