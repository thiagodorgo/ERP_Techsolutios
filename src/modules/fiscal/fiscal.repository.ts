import { randomUUID } from "node:crypto";

import type {
  FiscalConfiguration,
  FiscalServiceClassification,
  FiscalTaxRule,
  TenantFiscalSetting,
} from "./fiscal.types.js";
import { FiscalError } from "./fiscal.types.js";

export type CreateServiceClassificationInput = Omit<FiscalServiceClassification, "id" | "status" | "createdAt">;
export type CreateTaxRuleInput = Omit<FiscalTaxRule, "id" | "status" | "approvedBy" | "approvedAt" | "createdAt">;
export type CreateIssuerSettingInput = Omit<TenantFiscalSetting, "id" | "status" | "createdAt">;

export interface FiscalRepository {
  list(tenantId: string): Promise<FiscalConfiguration>;
  createServiceClassification(input: CreateServiceClassificationInput): Promise<FiscalServiceClassification>;
  createTaxRule(input: CreateTaxRuleInput): Promise<FiscalTaxRule>;
  createIssuerSetting(input: CreateIssuerSettingInput): Promise<TenantFiscalSetting>;
  reset?(): void;
}

export class InMemoryFiscalRepository implements FiscalRepository {
  private readonly services: FiscalServiceClassification[] = [];
  private readonly taxRules: FiscalTaxRule[] = [];
  private readonly issuerSettings: TenantFiscalSetting[] = [];

  async list(tenantId: string): Promise<FiscalConfiguration> {
    return {
      serviceClassifications: this.services.filter((item) => item.tenantId === tenantId),
      taxRules: this.taxRules.filter((item) => item.tenantId === tenantId),
      issuerSettings: this.issuerSettings.filter((item) => item.tenantId === tenantId),
    };
  }

  async createServiceClassification(input: CreateServiceClassificationInput): Promise<FiscalServiceClassification> {
    const record: FiscalServiceClassification = { ...input, id: randomUUID(), status: "DRAFT", createdAt: new Date() };
    this.services.push(record);
    return record;
  }

  async createTaxRule(input: CreateTaxRuleInput): Promise<FiscalTaxRule> {
    if (input.supersedesRuleId) this.assertPrevious(this.taxRules, input.tenantId, input.supersedesRuleId, "tax rule");
    const record: FiscalTaxRule = { ...input, id: randomUUID(), status: "DRAFT", createdAt: new Date() };
    this.taxRules.push(record);
    return record;
  }

  async createIssuerSetting(input: CreateIssuerSettingInput): Promise<TenantFiscalSetting> {
    if (input.supersedesSettingId) this.assertPrevious(this.issuerSettings, input.tenantId, input.supersedesSettingId, "issuer setting");
    const record: TenantFiscalSetting = { ...input, id: randomUUID(), status: "DRAFT", createdAt: new Date() };
    this.issuerSettings.push(record);
    return record;
  }

  reset(): void {
    this.services.length = 0;
    this.taxRules.length = 0;
    this.issuerSettings.length = 0;
  }

  private assertPrevious(records: readonly { tenantId: string; id: string }[], tenantId: string, id: string, label: string): void {
    if (!records.some((record) => record.tenantId === tenantId && record.id === id)) {
      throw new FiscalError(404, "FISCAL_VERSION_NOT_FOUND", "not_found", `Previous ${label} was not found.`);
    }
  }
}
