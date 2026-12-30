import { CoreSaasError } from "../core-saas/types/core-saas.types.js";

export type FiscalActor = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  readonly email?: string;
  readonly authType?: "jwt" | "legacy_headers";
};

export type FiscalStatus = "DRAFT" | "ACTIVE" | "RETIRED";
export type FiscalTaxLevel = "MUNICIPAL" | "STATE" | "FEDERAL";
export type FiscalTaxScope = "GROUP" | "YARD";
export type FiscalIssuerScope = "GROUP" | "TENANT";

export type FiscalServiceClassification = {
  readonly id: string;
  readonly tenantId: string;
  readonly branchId?: string;
  readonly allBranches?: boolean;
  readonly legacyDuplicate?: boolean;
  readonly serviceCode: string;
  readonly nationalServiceCode?: string;
  readonly municipalServiceCode?: string;
  readonly serviceMunicipalityCode?: string;
  readonly municipalSourceRef?: string;
  readonly approvedBy?: string;
  readonly approvedAt?: Date;
  readonly cnaeCode?: string;
  readonly description: string;
  readonly isWithheld: boolean;
  readonly isCte: boolean;
  readonly status: FiscalStatus;
  readonly effectiveFrom?: string;
  readonly effectiveTo?: string;
  readonly createdBy: string;
  readonly createdAt: Date;
};

export type FiscalTaxRule = {
  readonly id: string;
  readonly tenantId: string;
  readonly economicGroupId?: string;
  readonly yardId?: string;
  readonly supersedesRuleId?: string;
  readonly scopeType: FiscalTaxScope;
  readonly taxLevel: FiscalTaxLevel;
  readonly taxCode: string;
  readonly ratePercent: string;
  readonly regime: string;
  readonly incidenceMunicipalityCode?: string;
  readonly status: FiscalStatus;
  readonly legacyDuplicate?: boolean;
  readonly effectiveFrom?: string;
  readonly effectiveTo?: string;
  readonly source?: string;
  readonly approvedBy?: string;
  readonly approvedAt?: Date;
  readonly createdBy: string;
  readonly createdAt: Date;
};

export type TenantFiscalSetting = {
  readonly providerCode?: "NATIONAL" | import("./providers/private/private-nfse.contract.js").PrivateNfseProvider;
  readonly providerEnvironment?: "sandbox" | "production";
  readonly providerEmitterId?: string;
  readonly providerContractVersion?: string;
  readonly providerRoute?: "municipal" | "national";
  readonly providerFiscalProfile?: import("./providers/private/private-nfse.contract.js").PrivateNfseTaxProfile;
  readonly id: string;
  readonly tenantId: string;
  readonly economicGroupId?: string;
  readonly supersedesSettingId?: string;
  readonly scopeType: FiscalIssuerScope;
  readonly issuerDocument: string;
  readonly dpsSeries?: string;
  readonly issuerMunicipalityCode: string;
  readonly credentialSecretRef: string;
  readonly status: FiscalStatus;
  readonly effectiveFrom?: string;
  readonly effectiveTo?: string;
  readonly createdBy: string;
  readonly createdAt: Date;
};

export type FiscalConfiguration = {
  readonly serviceClassifications: readonly FiscalServiceClassification[];
  readonly taxRules: readonly FiscalTaxRule[];
  readonly issuerSettings: readonly TenantFiscalSetting[];
};

export class FiscalError extends CoreSaasError {
  constructor(statusCode: number, code: string, reason: string, message: string) {
    super(statusCode, code, reason, message);
  }
}
