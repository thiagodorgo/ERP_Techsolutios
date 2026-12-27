import { randomUUID } from "node:crypto";

import type {
  FiscalActor,
  FiscalConfiguration,
  FiscalServiceClassification,
  FiscalTaxRule,
  TenantFiscalSetting,
} from "./fiscal.types.js";
import { FiscalError } from "./fiscal.types.js";
import type { ClassificationChange } from "./fiscal-charge-link.js";

export type CreateServiceClassificationInput = Omit<FiscalServiceClassification, "id" | "status" | "legacyDuplicate" | "createdAt" | "approvedBy" | "approvedAt" | "serviceMunicipalityCode" | "municipalSourceRef">;
export type CreateTaxRuleInput = Omit<FiscalTaxRule, "id" | "status" | "legacyDuplicate" | "approvedBy" | "approvedAt" | "createdAt">;
export type CreateIssuerSettingInput = Omit<TenantFiscalSetting, "id" | "status" | "createdAt">;

export interface FiscalRepository {
  list(tenantId: string): Promise<FiscalConfiguration>;
  findIssuerSettingById(tenantId: string, issuerSettingId: string): Promise<TenantFiscalSetting | undefined>;
  createServiceClassification(input: CreateServiceClassificationInput): Promise<FiscalServiceClassification>;
  createTaxRule(input: CreateTaxRuleInput): Promise<FiscalTaxRule>;
  createIssuerSetting(input: CreateIssuerSettingInput): Promise<TenantFiscalSetting>;
  reset?(): void;
}

export type FiscalGroupMembership = {
  readonly tenantId: string;
  readonly groupId: string;
};

export class InMemoryFiscalRepository implements FiscalRepository {
  private readonly services: FiscalServiceClassification[] = [];
  private readonly taxRules: FiscalTaxRule[] = [];
  private readonly issuerSettings: TenantFiscalSetting[] = [];
  private readonly groupSources = new Map<string, string>();
  private readonly linkAudit: Array<{ actor: FiscalActor; action: string; id: string; data: object }> = [];

  constructor(private readonly groupMemberships: readonly FiscalGroupMembership[] = []) {}

  async list(tenantId: string): Promise<FiscalConfiguration> {
    const groupId = this.groupMemberships.find((membership) => membership.tenantId === tenantId)?.groupId;
    const sourceTenantId = groupId ? this.groupSources.get(groupId) : undefined;
    return {
      serviceClassifications: this.services.filter((item) => item.tenantId === tenantId),
      taxRules: uniqueById(this.taxRules.filter((item) =>
        (item.tenantId === tenantId && item.scopeType !== "GROUP") ||
        (sourceTenantId !== undefined && item.tenantId === sourceTenantId && item.scopeType === "GROUP" && item.economicGroupId === groupId),
      )),
      issuerSettings: uniqueById(this.issuerSettings.filter((item) =>
        (item.tenantId === tenantId && item.scopeType === "TENANT") ||
        (sourceTenantId !== undefined && item.tenantId === sourceTenantId && item.scopeType === "GROUP" && item.economicGroupId === groupId),
      )),
    };
  }

  async findIssuerSettingById(tenantId: string, issuerSettingId: string): Promise<TenantFiscalSetting | undefined> {
    return this.issuerSettings.find((setting) => setting.tenantId === tenantId && setting.id === issuerSettingId);
  }

  async createServiceClassification(input: CreateServiceClassificationInput): Promise<FiscalServiceClassification> {
    if (this.services.some((item) => item.tenantId === input.tenantId && item.status !== "RETIRED" && item.serviceCode === input.serviceCode)) {
      throw new FiscalError(409, "FISCAL_CONFIGURATION_AMBIGUOUS", "fiscal_service_code_exists", "A non-retired service classification already uses this code.");
    }
    const record: FiscalServiceClassification = { ...input, id: randomUUID(), status: "DRAFT", createdAt: new Date() };
    this.services.push(record);
    return record;
  }

  async createTaxRule(input: CreateTaxRuleInput): Promise<FiscalTaxRule> {
    const tenantId = input.scopeType === "GROUP" ? this.resolveGroupSource(input.economicGroupId!, input.tenantId) : input.tenantId;
    if (this.taxRules.some((item) => item.tenantId === tenantId && item.status !== "RETIRED" && item.taxCode === input.taxCode && item.scopeType === input.scopeType && (input.scopeType === "GROUP" ? item.economicGroupId === input.economicGroupId : item.yardId === input.yardId))) {
      throw new FiscalError(409, "FISCAL_CONFIGURATION_AMBIGUOUS", "fiscal_tax_rule_ambiguous", "A non-retired tax rule already uses this code and scope.");
    }
    if (input.supersedesRuleId) this.assertPrevious(this.taxRules, tenantId, input.supersedesRuleId, "tax rule");
    const record: FiscalTaxRule = { ...input, tenantId, id: randomUUID(), status: "DRAFT", createdAt: new Date() };
    this.taxRules.push(record);
    return record;
  }

  async createIssuerSetting(input: CreateIssuerSettingInput): Promise<TenantFiscalSetting> {
    const tenantId = input.scopeType === "GROUP" ? this.resolveGroupSource(input.economicGroupId!, input.tenantId) : input.tenantId;
    if (input.supersedesSettingId) this.assertPrevious(this.issuerSettings, tenantId, input.supersedesSettingId, "issuer setting");
    const record: TenantFiscalSetting = { ...input, tenantId, id: randomUUID(), status: "DRAFT", createdAt: new Date() };
    this.issuerSettings.push(record);
    return record;
  }

  changeMunicipalClassification(actor: FiscalActor, id: string, change: ClassificationChange): FiscalServiceClassification {
    const index = this.services.findIndex((item) => item.tenantId === actor.tenantId && item.id === id);
    const current = this.services[index];
    if (!current) throw new FiscalError(404, "NOT_FOUND", "not_found", "Fiscal configuration resource was not found.");
    const active = "approvedAt" in change;
    const updated: FiscalServiceClassification = active
      ? { ...current, status: "ACTIVE", approvedBy: actor.userId, approvedAt: change.approvedAt }
      : { ...current, ...change };
    this.recordLinkAudit(actor, active ? "fiscal.service_classification.activated" : "fiscal.service_classification.municipal_evidence_recorded", id, change);
    this.services[index] = updated;
    return updated;
  }

  recordLinkAudit(actor: FiscalActor, action: string, id: string, data: object): void {
    this.linkAudit.push({ actor, action, id, data });
  }

  reset(): void {
    this.linkAudit.length = 0;
    this.services.length = 0;
    this.taxRules.length = 0;
    this.issuerSettings.length = 0;
    this.groupSources.clear();
  }

  private resolveGroupSource(groupId: string, tenantId: string): string {
    const membership = this.groupMemberships.some((item) => item.groupId === groupId && item.tenantId === tenantId);
    if (this.groupMemberships.length > 0 && !membership) {
      throw new FiscalError(404, "FISCAL_GROUP_NOT_FOUND", "not_found", "Economic group was not found.");
    }
    const source = this.groupSources.get(groupId) ?? tenantId;
    this.groupSources.set(groupId, source);
    return source;
  }

  private assertPrevious(records: readonly { tenantId: string; id: string }[], tenantId: string, id: string, label: string): void {
    if (!records.some((record) => record.tenantId === tenantId && record.id === id)) {
      throw new FiscalError(404, "FISCAL_VERSION_NOT_FOUND", "not_found", `Previous ${label} was not found.`);
    }
  }
}

function uniqueById<T extends { readonly id: string }>(items: readonly T[]): T[] {
  return [...new Map(items.map((item) => [item.id, item])).values()];
}
