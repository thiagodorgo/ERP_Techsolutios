import { parsePrivateNfseTaxProfile } from "./providers/private/private-nfse.profile.js";
import { Prisma, type PrismaClient } from "@prisma/client";

import { setTenantRlsContext, withTenantRls } from "../../database/rls.js";
import { beforeBranchResourceLockForTests, canWriteBranchResourcesInTx } from "../core-saas/access-scope/branch-resource-scope.js";
import { todayBusinessDate } from "../subscription-billing/economic-groups/membership.rules.js";
import type {
  CreateIssuerSettingInput,
  CreateServiceClassificationInput,
  CreateTaxRuleInput,
  FiscalRepository,
} from "./fiscal.repository.js";
import type { FiscalConfiguration, FiscalServiceClassification, FiscalTaxRule, TenantFiscalSetting } from "./fiscal.types.js";
import { FiscalError } from "./fiscal.types.js";

type Tx = Prisma.TransactionClient;
type ServiceRow = Prisma.FiscalServiceClassificationGetPayload<Record<string, never>>;
type TaxRuleRow = Prisma.FiscalTaxRuleGetPayload<Record<string, never>>;
type SettingRow = Prisma.TenantFiscalSettingGetPayload<Record<string, never>>;

export type FiscalTaxProfileDraft = Omit<FiscalTaxRule, "id"> & {
  readonly status: "DRAFT";
  readonly effectiveFrom?: never;
  readonly effectiveTo?: never;
};

export type FiscalClock = () => Date;
export const systemFiscalClock: FiscalClock = () => new Date();

// O vínculo de grupo vale por DIA de negócio de São Paulo, `[valid_from, valid_to)`, em coluna `date`. O dia de hoje
// vira a meia-noite UTC daquele dia civil, o mesmo valor que a coluna guarda; comparar com o instante faria o dia
// virar às 21:00 de São Paulo.
export function fiscalMembershipDay(now: Date): Date {
  return new Date(`${todayBusinessDate(now)}T00:00:00.000Z`);
}

export class PrismaFiscalRepository implements FiscalRepository {
  constructor(private readonly tx: Tx, private readonly clock: FiscalClock = systemFiscalClock) {}

  async list(tenantId: string, includeServiceClassifications = true): Promise<FiscalConfiguration> {
    const [services, taxRules, issuerSettings] = await Promise.all([
      includeServiceClassifications
        ? this.tx.fiscalServiceClassification.findMany({ where: { tenant_id: tenantId }, orderBy: { created_at: "asc" } })
        : [],
      this.tx.fiscalTaxRule.findMany({ where: { tenant_id: tenantId }, orderBy: { created_at: "asc" } }),
      this.tx.tenantFiscalSetting.findMany({ where: { tenant_id: tenantId }, orderBy: { created_at: "asc" } }),
    ]);
    return {
      serviceClassifications: services.map(mapService),
      taxRules: taxRules.map(mapTaxRule),
      issuerSettings: issuerSettings.map(mapSetting),
    };
  }

  async findIssuerSettingById(tenantId: string, issuerSettingId: string): Promise<TenantFiscalSetting | undefined> {
    const row = await this.tx.tenantFiscalSetting.findFirst({ where: { tenant_id: tenantId, id: issuerSettingId } });
    return row ? mapSetting(row) : undefined;
  }

  async listGroup(tenantId: string, groupId: string): Promise<Pick<FiscalConfiguration, "taxRules" | "issuerSettings">> {
    const [taxRules, issuerSettings] = await Promise.all([
      this.tx.fiscalTaxRule.findMany({
        where: { tenant_id: tenantId, economic_group_id: groupId, scope_type: "GROUP" },
        orderBy: { created_at: "asc" },
      }),
      this.tx.tenantFiscalSetting.findMany({
        where: { tenant_id: tenantId, economic_group_id: groupId, scope_type: "GROUP" },
        orderBy: { created_at: "asc" },
      }),
    ]);
    return { taxRules: taxRules.map(mapTaxRule), issuerSettings: issuerSettings.map(mapSetting) };
  }

  async createServiceClassification(input: CreateServiceClassificationInput): Promise<FiscalServiceClassification> {
    const actor = { tenantId: input.tenantId, userId: input.createdBy };
    await beforeBranchResourceLockForTests(actor);
    if (!(await canWriteBranchResourcesInTx(this.tx, actor, [input.branchId ?? null]))) {
      throw new FiscalError(403, "FORBIDDEN", "branch_scope_forbidden", "The actor cannot change service classifications of this branch.");
    }
    const duplicate = () => new FiscalError(409, "FISCAL_CONFIGURATION_AMBIGUOUS", "fiscal_service_code_exists", "A non-retired service classification already uses this code.");
    const existing = await this.tx.fiscalServiceClassification.findFirst({
      where: { tenant_id: input.tenantId, service_code: input.serviceCode, status: { not: "RETIRED" } },
      select: { id: true },
    });
    if (existing) throw duplicate();
    try {
      const row = await this.tx.fiscalServiceClassification.create({
        data: {
          tenant_id: input.tenantId,
          branch_id: input.branchId,
          all_branches: input.allBranches,
          service_code: input.serviceCode,
          national_service_code: input.nationalServiceCode,
          municipal_service_code: input.municipalServiceCode,
          cnae_code: input.cnaeCode,
          description: input.description,
          is_withheld: input.isWithheld,
          is_cte: input.isCte,
          status: "DRAFT",
          effective_from: toDate(input.effectiveFrom),
          effective_to: toDate(input.effectiveTo),
          created_by: input.createdBy,
          updated_by: input.createdBy,
        },
      });
      return mapService(row);
    } catch (error) {
      throw translateConstraint(error, duplicate);
    }
  }

  async createTaxProfileDraft(draft: FiscalTaxProfileDraft): Promise<FiscalTaxRule> {
    if (draft.scopeType === "YARD") return this.writeTaxProfileVersion(draft);

    const groupId = draft.economicGroupId!;
    const businessDay = fiscalMembershipDay(draft.createdAt);
    const active = await activeGroupIdInTransaction(this.tx, draft.tenantId, businessDay);
    const group = await this.tx.economicGroup.findFirst({ where: { id: groupId, deleted_at: null }, select: { id: true } });
    if (active !== groupId || !group) {
      throw new FiscalError(404, "FISCAL_GROUP_NOT_FOUND", "not_found", "Economic group was not found.");
    }
    const { source_tenant_id: tenantId } = await ensureGroupFiscalSource(this.tx, draft.tenantId, groupId, draft.createdBy);
    await setTenantRlsContext(this.tx, tenantId);
    if (await activeGroupIdInTransaction(this.tx, tenantId, businessDay) !== groupId) {
      throw new FiscalError(409, "FISCAL_GROUP_SOURCE_INVALID", "invalid_group_source", "Fiscal group source is invalid.");
    }
    return this.writeTaxProfileVersion({ ...draft, tenantId });
  }

  private async writeTaxProfileVersion(draft: FiscalTaxProfileDraft): Promise<FiscalTaxRule> {
    if (draft.supersedesRuleId) {
      // A retirada libera a chave aberta. O CHECK de RETIRED exige o ator e a data da retirada.
      const retired = await this.tx.fiscalTaxRule.updateMany({
        where: {
          tenant_id: draft.tenantId,
          id: draft.supersedesRuleId,
          scope_type: draft.scopeType,
          yard_id: draft.yardId ?? null,
          economic_group_id: draft.economicGroupId ?? null,
          tax_level: draft.taxLevel,
          tax_code: draft.taxCode,
          status: "DRAFT",
          effective_from: null,
          effective_to: null,
          legacy_duplicate: false,
        },
        data: { status: "RETIRED", approved_by: draft.createdBy, approved_at: draft.createdAt },
      });
      if (retired.count !== 1) {
        throw new FiscalError(409, "FISCAL_VERSION_SCOPE_MISMATCH", "tax_profile_version_conflict", "A versão indicada não é o rascunho atual deste perfil.");
      }
    }
    return this.createTaxRule(draft, draft.createdAt);
  }

  async createTaxRule(input: CreateTaxRuleInput, createdAt?: Date): Promise<FiscalTaxRule> {
    await this.assertPrevious("rule", input.tenantId, input.supersedesRuleId, input.scopeType, input.economicGroupId, input.yardId);
    await this.assertGroupMembership(input.tenantId, input.economicGroupId);
    const duplicate = () => new FiscalError(409, "FISCAL_CONFIGURATION_AMBIGUOUS", "fiscal_tax_rule_ambiguous", "A non-retired tax rule already uses this code and scope.");
    const existing = await this.tx.fiscalTaxRule.findFirst({
      where: {
        tenant_id: input.tenantId,
        tax_code: input.taxCode,
        scope_type: input.scopeType,
        status: { not: "RETIRED" },
        ...(input.scopeType === "GROUP" ? { economic_group_id: input.economicGroupId } : { yard_id: input.yardId }),
      },
      select: { id: true },
    });
    if (existing) throw duplicate();
    try {
      const row = await this.tx.fiscalTaxRule.create({
        data: {
          tenant_id: input.tenantId,
          economic_group_id: input.economicGroupId,
          yard_id: input.yardId,
          supersedes_rule_id: input.supersedesRuleId,
          scope_type: input.scopeType,
          tax_level: input.taxLevel,
          tax_code: input.taxCode,
          rate_percent: new Prisma.Decimal(input.ratePercent),
          regime: input.regime,
          incidence_municipality_code: input.incidenceMunicipalityCode,
          status: "DRAFT",
          effective_from: toDate(input.effectiveFrom),
          effective_to: toDate(input.effectiveTo),
          source: input.source,
          created_by: input.createdBy,
          created_at: createdAt,
        },
      });
      return mapTaxRule(row);
    } catch (error) {
      throw translateConstraint(error, duplicate);
    }
  }

  async createIssuerSetting(input: CreateIssuerSettingInput): Promise<TenantFiscalSetting> {
    await this.assertPrevious("setting", input.tenantId, input.supersedesSettingId, input.scopeType, input.economicGroupId);
    await this.assertGroupMembership(input.tenantId, input.economicGroupId);
    const row = await this.tx.tenantFiscalSetting.create({
      data: {
        tenant_id: input.tenantId,
        economic_group_id: input.economicGroupId,
        supersedes_setting_id: input.supersedesSettingId,
        scope_type: input.scopeType,
        issuer_document: input.issuerDocument,
        dps_series: input.dpsSeries,
        issuer_municipality_code: input.issuerMunicipalityCode,
        credential_secret_ref: input.credentialSecretRef,
        provider_code: input.providerCode ?? "NATIONAL",
        provider_environment: input.providerEnvironment ?? "sandbox",
        provider_emitter_id: input.providerEmitterId,
        provider_contract_version: input.providerContractVersion ?? "1.02",
        provider_route: input.providerRoute ?? "national",
        provider_fiscal_profile: input.providerFiscalProfile as unknown as Prisma.InputJsonValue | undefined,
        status: "DRAFT",
        effective_from: toDate(input.effectiveFrom),
        effective_to: toDate(input.effectiveTo),
        created_by: input.createdBy,
      },
    });
    return mapSetting(row);
  }

  private async assertPrevious(
    kind: "rule" | "setting",
    tenantId: string,
    id: string | undefined,
    scopeType: string,
    groupId?: string,
    yardId?: string,
  ): Promise<void> {
    if (!id) return;
    const found = kind === "rule"
      ? await this.tx.fiscalTaxRule.findFirst({
          where: { tenant_id: tenantId, id },
          select: { id: true, scope_type: true, economic_group_id: true, yard_id: true },
        })
      : await this.tx.tenantFiscalSetting.findFirst({
          where: { tenant_id: tenantId, id },
          select: { id: true, scope_type: true, economic_group_id: true },
        });
    if (!found) throw new FiscalError(404, "FISCAL_VERSION_NOT_FOUND", "not_found", "Previous fiscal version was not found.");
    if (
      found.scope_type !== scopeType ||
      found.economic_group_id !== (groupId ?? null) ||
      (kind === "rule" && "yard_id" in found && found.yard_id !== (yardId ?? null))
    ) {
      throw new FiscalError(409, "FISCAL_VERSION_SCOPE_MISMATCH", "version_scope_mismatch", "Previous fiscal version belongs to another scope.");
    }
  }

  private async assertGroupMembership(tenantId: string, groupId?: string): Promise<void> {
    if (!groupId) return;
    const membershipDay = fiscalMembershipDay(this.clock());
    const membership = await this.tx.economicGroupMember.findFirst({
      where: { tenant_id: tenantId, group_id: groupId, valid_from: { lte: membershipDay }, OR: [{ valid_to: null }, { valid_to: { gt: membershipDay } }] },
      select: { id: true },
    });
    if (!membership) throw new FiscalError(404, "FISCAL_GROUP_NOT_FOUND", "not_found", "Economic group was not found.");
  }
}

export class RlsPrismaFiscalRepository implements FiscalRepository {
  constructor(private readonly prisma: PrismaClient, private readonly clock: FiscalClock = systemFiscalClock) {}

  async list(tenantId: string): Promise<FiscalConfiguration> {
    const local = await withTenantRls(this.prisma, tenantId, (tx) => new PrismaFiscalRepository(tx, this.clock).list(tenantId));
    const groupId = await this.activeGroupId(tenantId);
    const localOnly: FiscalConfiguration = {
      serviceClassifications: local.serviceClassifications,
      taxRules: local.taxRules.filter((rule) => rule.scopeType !== "GROUP"),
      issuerSettings: local.issuerSettings.filter((setting) => setting.scopeType !== "GROUP"),
    };
    if (!groupId) return localOnly;
    const source = await this.prisma.economicGroupFiscalSource.findUnique({
      where: { group_id: groupId },
      select: { source_tenant_id: true, group: { select: { deleted_at: true } } },
    });
    if (!source) return localOnly;
    if (source.group.deleted_at !== null) {
      throw new FiscalError(409, "FISCAL_GROUP_SOURCE_INVALID", "invalid_group_source", "Fiscal group source is invalid.");
    }
    await this.assertActiveMembership(source.source_tenant_id, groupId);
    const inherited = await withTenantRls(this.prisma, source.source_tenant_id, (tx) =>
      new PrismaFiscalRepository(tx, this.clock).listGroup(source.source_tenant_id, groupId));
    return {
      serviceClassifications: localOnly.serviceClassifications,
      taxRules: uniqueById([...localOnly.taxRules, ...inherited.taxRules]),
      issuerSettings: uniqueById([...localOnly.issuerSettings, ...inherited.issuerSettings]),
    };
  }

  findIssuerSettingById(tenantId: string, issuerSettingId: string): Promise<TenantFiscalSetting | undefined> {
    return withTenantRls(this.prisma, tenantId, (tx) => new PrismaFiscalRepository(tx, this.clock).findIssuerSettingById(tenantId, issuerSettingId));
  }

  createServiceClassification(input: CreateServiceClassificationInput) { return withTenantRls(this.prisma, input.tenantId, (tx) => new PrismaFiscalRepository(tx, this.clock).createServiceClassification(input)); }

  async createTaxRule(input: CreateTaxRuleInput): Promise<FiscalTaxRule> {
    const tenantId = input.scopeType === "GROUP"
      ? await this.resolveOrCreateGroupSource(input.tenantId, input.economicGroupId!, input.createdBy)
      : input.tenantId;
    return withTenantRls(this.prisma, tenantId, (tx) => new PrismaFiscalRepository(tx, this.clock).createTaxRule({ ...input, tenantId }));
  }

  async createIssuerSetting(input: CreateIssuerSettingInput): Promise<TenantFiscalSetting> {
    const tenantId = input.scopeType === "GROUP"
      ? await this.resolveOrCreateGroupSource(input.tenantId, input.economicGroupId!, input.createdBy)
      : input.tenantId;
    return withTenantRls(this.prisma, tenantId, (tx) => new PrismaFiscalRepository(tx, this.clock).createIssuerSetting({ ...input, tenantId }));
  }

  private async activeGroupId(tenantId: string): Promise<string | undefined> {
    const activeDay = fiscalMembershipDay(this.clock());
    const memberships = await withTenantRls(this.prisma, tenantId, (tx) => tx.economicGroupMember.findMany({
      where: { tenant_id: tenantId, valid_from: { lte: activeDay }, OR: [{ valid_to: null }, { valid_to: { gt: activeDay } }] },
      select: { group_id: true },
      take: 2,
    }));
    if (memberships.length > 1) {
      throw new FiscalError(409, "FISCAL_GROUP_AMBIGUOUS", "ambiguous_group_membership", "Economic group membership is ambiguous.");
    }
    return memberships[0]?.group_id;
  }

  private async assertActiveMembership(tenantId: string, groupId: string): Promise<void> {
    const active = await this.activeGroupId(tenantId);
    if (active !== groupId) {
      throw new FiscalError(409, "FISCAL_GROUP_SOURCE_INVALID", "invalid_group_source", "Fiscal group source is invalid.");
    }
  }

  private async resolveOrCreateGroupSource(tenantId: string, groupId: string, createdBy: string): Promise<string> {
    const active = await this.activeGroupId(tenantId);
    const group = await this.prisma.economicGroup.findFirst({ where: { id: groupId, deleted_at: null }, select: { id: true } });
    if (active !== groupId || !group) {
      throw new FiscalError(404, "FISCAL_GROUP_NOT_FOUND", "not_found", "Economic group was not found.");
    }
    const source = await ensureGroupFiscalSource(this.prisma, tenantId, groupId, createdBy);
    await this.assertActiveMembership(source.source_tenant_id, groupId);
    return source.source_tenant_id;
  }
}

async function ensureGroupFiscalSource(tx: Tx, tenantId: string, groupId: string, createdBy: string) {
  return tx.economicGroupFiscalSource.upsert({
    where: { group_id: groupId },
    update: {},
    create: { group_id: groupId, source_tenant_id: tenantId, created_by: createdBy },
    select: { source_tenant_id: true },
  });
}

// B-LEG-M05-05 F2b (EM-M05-05-porta-fiscal-tx): a mesma configuração que `RlsPrismaFiscalRepository.list` devolve, lida
// INTEIRA dentro da transação que o chamador já abriu (o M05 decide a DRAFT nela, em RepeatableRead). Não abre transação,
// não instancia cliente, não chama `withTenantRls`. A troca de RLS para a organização-fonte do grupo só acontece depois de
// validar o vínculo do ator e a fonte, e o contexto do ator é restaurado no `finally`, antes de o chamador gravar ou decidir.
// `businessDay` é o dia de negócio capturado UMA vez pelo chamador (mesmo valor de `fiscalMembershipDay`).
export async function listFiscalConfigurationInTransaction(
  tx: Tx,
  actorTenantId: string,
  businessDay: Date,
  includeServiceClassifications = true,
): Promise<FiscalConfiguration> {
  const local = await new PrismaFiscalRepository(tx).list(actorTenantId, includeServiceClassifications);
  assertTenantRows([...local.serviceClassifications, ...local.taxRules, ...local.issuerSettings], actorTenantId);
  const localOnly: FiscalConfiguration = {
    serviceClassifications: local.serviceClassifications,
    taxRules: local.taxRules.filter((rule) => rule.scopeType !== "GROUP"),
    issuerSettings: local.issuerSettings.filter((setting) => setting.scopeType !== "GROUP"),
  };
  const groupId = await activeGroupIdInTransaction(tx, actorTenantId, businessDay);
  if (!groupId) return localOnly;
  const source = await tx.economicGroupFiscalSource.findUnique({
    where: { group_id: groupId },
    select: { source_tenant_id: true, group: { select: { deleted_at: true } } },
  });
  if (!source) return localOnly;
  if (source.group.deleted_at !== null) {
    throw new FiscalError(409, "FISCAL_GROUP_SOURCE_INVALID", "invalid_group_source", "Fiscal group source is invalid.");
  }
  let inherited: Pick<FiscalConfiguration, "taxRules" | "issuerSettings">;
  try {
    await setTenantRlsContext(tx, source.source_tenant_id);
    if ((await activeGroupIdInTransaction(tx, source.source_tenant_id, businessDay)) !== groupId) {
      throw new FiscalError(409, "FISCAL_GROUP_SOURCE_INVALID", "invalid_group_source", "Fiscal group source is invalid.");
    }
    inherited = await new PrismaFiscalRepository(tx).listGroup(source.source_tenant_id, groupId);
  } finally {
    await setTenantRlsContext(tx, actorTenantId);
  }
  for (const row of [...inherited.taxRules, ...inherited.issuerSettings]) {
    if (row.tenantId !== source.source_tenant_id || row.economicGroupId !== groupId || row.scopeType !== "GROUP") {
      throw new FiscalError(409, "FISCAL_GROUP_SOURCE_INVALID", "invalid_group_source", "Fiscal group source is invalid.");
    }
  }
  return {
    serviceClassifications: localOnly.serviceClassifications,
    taxRules: uniqueById([...localOnly.taxRules, ...inherited.taxRules]),
    issuerSettings: uniqueById([...localOnly.issuerSettings, ...inherited.issuerSettings]),
  };
}

async function activeGroupIdInTransaction(tx: Tx, tenantId: string, activeDay: Date): Promise<string | undefined> {
  const memberships = await tx.economicGroupMember.findMany({
    where: { tenant_id: tenantId, valid_from: { lte: activeDay }, OR: [{ valid_to: null }, { valid_to: { gt: activeDay } }] },
    select: { group_id: true },
    take: 2,
  });
  if (memberships.length > 1) {
    throw new FiscalError(409, "FISCAL_GROUP_AMBIGUOUS", "ambiguous_group_membership", "Economic group membership is ambiguous.");
  }
  return memberships[0]?.group_id;
}

function assertTenantRows(rows: readonly { readonly tenantId: string }[], tenantId: string): void {
  if (rows.some((row) => row.tenantId !== tenantId)) {
    throw new FiscalError(409, "FISCAL_GROUP_SOURCE_INVALID", "invalid_group_source", "Fiscal configuration row belongs to another organization.");
  }
}

export async function createPrismaFiscalRepository(): Promise<RlsPrismaFiscalRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaFiscalRepository(prisma);
}

export function mapService(row: ServiceRow): FiscalServiceClassification {
  return { id: row.id, tenantId: row.tenant_id, branchId: row.branch_id ?? undefined, allBranches: row.all_branches, legacyDuplicate: row.legacy_duplicate, serviceCode: row.service_code, nationalServiceCode: row.national_service_code ?? undefined, municipalServiceCode: row.municipal_service_code ?? undefined, serviceMunicipalityCode: row.service_municipality_code ?? undefined, municipalSourceRef: row.municipal_source_ref ?? undefined, approvedBy: row.approved_by ?? undefined, approvedAt: row.approved_at ?? undefined, cnaeCode: row.cnae_code ?? undefined, description: row.description, isWithheld: row.is_withheld, isCte: row.is_cte, status: fiscalStatus(row.status), effectiveFrom: dateText(row.effective_from), effectiveTo: dateText(row.effective_to), createdBy: row.created_by, createdAt: row.created_at };
}
function mapTaxRule(row: TaxRuleRow): FiscalTaxRule {
  return { id: row.id, tenantId: row.tenant_id, economicGroupId: row.economic_group_id ?? undefined, yardId: row.yard_id ?? undefined, supersedesRuleId: row.supersedes_rule_id ?? undefined, scopeType: taxScope(row.scope_type), taxLevel: taxLevel(row.tax_level), taxCode: row.tax_code, ratePercent: row.rate_percent.toString(), regime: row.regime, incidenceMunicipalityCode: row.incidence_municipality_code ?? undefined, status: fiscalStatus(row.status), legacyDuplicate: row.legacy_duplicate, effectiveFrom: dateText(row.effective_from), effectiveTo: dateText(row.effective_to), source: row.source ?? undefined, approvedBy: row.approved_by ?? undefined, approvedAt: row.approved_at ?? undefined, createdBy: row.created_by, createdAt: row.created_at };
}
function mapSetting(row: SettingRow): TenantFiscalSetting {
  return { providerFiscalProfile: parsePrivateNfseTaxProfile(row.provider_fiscal_profile), providerCode: row.provider_code as TenantFiscalSetting["providerCode"], providerEnvironment: row.provider_environment as TenantFiscalSetting["providerEnvironment"], providerEmitterId: row.provider_emitter_id ?? undefined, providerContractVersion: row.provider_contract_version, providerRoute: row.provider_route as TenantFiscalSetting["providerRoute"], id: row.id, tenantId: row.tenant_id, economicGroupId: row.economic_group_id ?? undefined, supersedesSettingId: row.supersedes_setting_id ?? undefined, scopeType: issuerScope(row.scope_type), issuerDocument: row.issuer_document, dpsSeries: row.dps_series ?? undefined, issuerMunicipalityCode: row.issuer_municipality_code, credentialSecretRef: row.credential_secret_ref, status: fiscalStatus(row.status), effectiveFrom: dateText(row.effective_from), effectiveTo: dateText(row.effective_to), createdBy: row.created_by, createdAt: row.created_at };
}
function toDate(value?: string): Date | undefined { return value ? new Date(`${value}T00:00:00.000Z`) : undefined; }
function dateText(value?: Date | null): string | undefined { return value ? value.toISOString().slice(0, 10) : undefined; }
function fiscalStatus(value: string): FiscalServiceClassification["status"] {
  if (value === "DRAFT" || value === "ACTIVE" || value === "RETIRED") return value;
  throw new FiscalError(500, "INVALID_FISCAL_STATE", "invalid_status", "Stored fiscal status is invalid.");
}
function taxScope(value: string): FiscalTaxRule["scopeType"] {
  if (value === "GROUP" || value === "YARD") return value;
  throw new FiscalError(500, "INVALID_FISCAL_STATE", "invalid_scope", "Stored fiscal scope is invalid.");
}
function taxLevel(value: string): FiscalTaxRule["taxLevel"] {
  if (value === "MUNICIPAL" || value === "STATE" || value === "FEDERAL") return value;
  throw new FiscalError(500, "INVALID_FISCAL_STATE", "invalid_level", "Stored fiscal level is invalid.");
}
function issuerScope(value: string): TenantFiscalSetting["scopeType"] {
  if (value === "GROUP" || value === "TENANT") return value;
  throw new FiscalError(500, "INVALID_FISCAL_STATE", "invalid_scope", "Stored issuer scope is invalid.");
}
function translateConstraint(error: unknown, duplicate: () => FiscalError): unknown {
  if (typeof error !== "object" || error === null || !("code" in error)) return error;
  if (error.code === "P2002") return duplicate();
  if (error.code === "P2003") return new FiscalError(404, "FISCAL_SCOPE_NOT_FOUND", "not_found", "Fiscal scope was not found.");
  return error;
}

function uniqueById<T extends { readonly id: string }>(items: readonly T[]): T[] {
  return [...new Map(items.map((item) => [item.id, item])).values()];
}
