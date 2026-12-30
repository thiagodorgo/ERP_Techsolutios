import { env } from "../../config/env.js";
import { isPrivateNfseProvider, privateNfseBinding } from "./providers/private/private-nfse.selection.js";
import { assertCreationRequirements } from "../creation-requirements/creation-requirements.js";
import { withTenantRls } from "../../database/rls.js";
import type { Prisma, PrismaClient } from "@prisma/client";
import { UUID_PATTERN } from "../auth/services/session-liveness.service.js";
import {
  canReadBranchResource,
  resolveReadableBranchResourceScope,
  RlsYardBranchReader,
  type ReadableBranchResourceScope,
  type YardBranchReader,
} from "../core-saas/access-scope/branch-resource-scope.js";
import { canAccessScopedResource, resolveActorAccessScope, type EffectiveUserAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import { resolveCanonicalUserAccessScopes, RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import { PrismaGroupManagerMarksReader } from "../group-panel/group-panel.prisma.js";
import { FiscalError, type FiscalActor, type FiscalConfiguration, type FiscalTaxRule, type TenantFiscalSetting } from "./fiscal.types.js";
import { InMemoryFiscalRepository, type FiscalRepository } from "./fiscal.repository.js";
import { fiscalMembershipDay, PrismaFiscalRepository, RlsPrismaFiscalRepository, systemFiscalClock, type FiscalClock, type FiscalTaxProfileDraft } from "./fiscal-prisma.repository.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { isIsoCalendarDate, parseIssuerSetting, parseServiceClassification, parseTaxRule } from "./fiscal.validators.js";
import { todayBusinessDate } from "../subscription-billing/economic-groups/membership.rules.js";
import { canActivateMunicipalClassification, canWriteFiscalClassification, canWriteMunicipalEvidence, FiscalChargeLinkService } from "./fiscal-charge-link.js";
import { MemoryFiscalLinkStore } from "./fiscal-charge-link-memory.js";
import { PrismaFiscalLinkStore } from "./fiscal-charge-link-prisma.js";
import { PrismaCteSequenceRepository } from "./fiscal-sequence.repository.js";
import type { NfseIssuerContext } from "./nfse-issuer.port.js";

type Raw = Record<string, unknown>;

export interface FiscalGroupAuthorizer {
  assertManager(actor: FiscalActor, groupId: string, tx?: Prisma.TransactionClient): Promise<void>;
}

export class DenyFiscalGroupAuthorizer implements FiscalGroupAuthorizer {
  async assertManager(): Promise<void> {
    throw new FiscalError(403, "FORBIDDEN", "not_group_manager", "Only the economic group manager may change group fiscal configuration.");
  }
}

export interface FiscalYardAuthorizer {
  assertAccess(actor: FiscalActor, yardId: string, tx?: Prisma.TransactionClient): Promise<void>;
  // Escopo para a listagem global: sem o fallback grosseiro de gerente de grupo — a tela lista somente o
  // que o escopo persistido (user_access_scopes) concede, direto de resolveActorAccessScope.
  resolveAccessScope(actor: FiscalActor): Promise<EffectiveUserAccessScope>;
  // B-SEG-ROTAS-ESCOPO-PATIO: a mesma regra de assertAccess, em lote, para a leitura da
  // configuração. Autorizador sem o método esconde toda regra YARD (fail-closed).
  accessibleYardIds?(actor: FiscalActor, yardIds: readonly string[]): Promise<ReadonlySet<string>>;
}

export class DenyFiscalYardAuthorizer implements FiscalYardAuthorizer {
  async assertAccess(): Promise<void> {
    throw new FiscalError(403, "FORBIDDEN", "yard_scope_forbidden", "The actor cannot change fiscal configuration for this yard.");
  }

  async resolveAccessScope(): Promise<EffectiveUserAccessScope> {
    return { organizationWide: false, branchIds: new Set(), yardIds: new Set(), teamIds: new Set(), authorityIds: new Set() };
  }
}

export class PrismaFiscalYardAuthorizer implements FiscalYardAuthorizer {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly scopes = new RlsUserAccessScopeRepository(prisma),
    private readonly marks = new PrismaGroupManagerMarksReader(prisma),
    private readonly clock: FiscalClock = systemFiscalClock,
  ) {}

  async resolveAccessScope(actor: FiscalActor): Promise<EffectiveUserAccessScope> {
    return resolveActorAccessScope(this.scopes, actor);
  }

  async assertAccess(actor: FiscalActor, yardId: string, tx?: Prisma.TransactionClient): Promise<void> {
    if (tx && !await lockFiscalActorScope(tx, actor, yardId)) return new DenyFiscalYardAuthorizer().assertAccess();
    if ((await this.accessibleYardIds(actor, [yardId], tx)).has(yardId)) return;
    return new DenyFiscalYardAuthorizer().assertAccess();
  }

  async accessibleYardIds(actor: FiscalActor, yardIds: readonly string[], tx?: Prisma.TransactionClient): Promise<ReadonlySet<string>> {
    if (yardIds.length === 0) return new Set<string>();
    const scope = await resolveFiscalActorScope(this.scopes, actor, tx);
    const inScope = new Set(yardIds.filter((yardId) => canAccessScopedResource(scope, { yardId })));
    const remaining = yardIds.filter((yardId) => !inScope.has(yardId));
    if (remaining.length === 0) return inScope;
    if (!actor.email || actor.authType === undefined || actor.authType === "legacy_headers") return inScope;
    const managerMarks = await this.marks.listMarksForActor(
      actor as import("../auth/types/auth.types.js").AuthenticatedActor, tx,
    );
    const managedGroupIds = managerMarks.filter((mark) => mark.revokedAt === null).map((mark) => mark.groupId);
    if (managedGroupIds.length === 0) return inScope;
    const managerDay = fiscalMembershipDay(this.clock());
    const readGroupReach = async (client: Prisma.TransactionClient) => {
      const [yards, membership] = await Promise.all([
        client.yard.findMany({ where: { tenant_id: actor.tenantId, id: { in: remaining } }, select: { id: true } }),
        client.economicGroupMember.findFirst({
          where: {
            tenant_id: actor.tenantId,
            group_id: { in: managedGroupIds },
            valid_from: { lte: managerDay },
            OR: [{ valid_to: null }, { valid_to: { gt: managerDay } }],
          },
          select: { id: true },
        }),
      ]);
      return membership === null ? [] : yards.map((yard) => yard.id);
    };
    const viaGroup = await (tx ? readGroupReach(tx) : withTenantRls(this.prisma, actor.tenantId, readGroupReach));
    return new Set([...inScope, ...viaGroup]);
  }
}

function resolveFiscalActorScope(scopes: UserAccessScopeReader, actor: FiscalActor, tx?: Prisma.TransactionClient) {
  return resolveActorAccessScope(tx ? {
    listByUserForTenant: (userId, tenantId) => resolveCanonicalUserAccessScopes(tx, userId, tenantId),
  } : scopes, actor);
}

// A troca de concessões usa FOR NO KEY UPDATE na mesma linha do usuário.
// O chamador já tem a trava do processo. Aqui a ordem é pátio e depois usuário.
export async function lockFiscalActorScope(
  tx: Prisma.TransactionClient,
  actor: Pick<FiscalActor, "tenantId" | "userId">,
  yardId?: string,
): Promise<boolean> {
  if (!UUID_PATTERN.test(actor.userId)) return false;
  if (yardId) {
    const yards = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM yards WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${yardId}::uuid FOR SHARE`;
    if (yards.length !== 1) return false;
  }
  const users = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM users WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${actor.userId}::uuid AND status = 'active' FOR SHARE`;
  return users.length === 1;
}

export interface FiscalOrgAuthorizer {
  assertOrganizationWide(actor: FiscalActor, tx?: Prisma.TransactionClient): Promise<void>;
}

export class AllowMemoryFiscalOrgAuthorizer implements FiscalOrgAuthorizer {
  async assertOrganizationWide(): Promise<void> {}
}

export class DenyFiscalOrgAuthorizer implements FiscalOrgAuthorizer {
  async assertOrganizationWide(): Promise<void> {
    throw new FiscalError(403, "FORBIDDEN", "org_scope_forbidden", "Only an organization-wide actor may change tenant fiscal configuration.");
  }
}

// Emissor TENANT vale para a organização inteira: recurso sem dimensão só passa com grant
// ORGANIZATION (canAccessScopedResource é fail-closed). A produção liga este autorizador em
// createDefaultFiscalService; o default inerte segue a convenção AllowMemoryFiscalYardAuthorizer
// (memória/dev não tem escopo persistido em user_access_scopes).
export class PrismaFiscalOrgAuthorizer implements FiscalOrgAuthorizer {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly scopes = new RlsUserAccessScopeRepository(prisma),
  ) {}

  async assertOrganizationWide(actor: FiscalActor, tx?: Prisma.TransactionClient): Promise<void> {
    if (tx && !await lockFiscalActorScope(tx, actor)) return new DenyFiscalOrgAuthorizer().assertOrganizationWide();
    const scope = await resolveFiscalActorScope(this.scopes, actor, tx);
    if (!canAccessScopedResource(scope, {})) return new DenyFiscalOrgAuthorizer().assertOrganizationWide();
  }
}

type FiscalBranchReach = { readonly scope: EffectiveUserAccessScope; readonly readable: ReadableBranchResourceScope };

// B-SEG-RECORTE-PATIO (F03) — a classificação de serviço fiscal é da filial (ou geral, sem filial). Regra do dono
// (PP-SEG-FILIAL-RECURSO, "Vê, mas não edita"): o ator restrito LÊ as classificações da filial dele, da filial que
// contém o pátio dele e as gerais; CRIAR com filial exige a filial concedida, e criar a geral exige a organização
// inteira. Leitura e escrita são decisões separadas (canReadBranchResource × canWriteBranchResource do helper da
// F02); o autorizador de regra de imposto (PrismaFiscalYardAuthorizer) não substitui o helper. Sem leitor de
// alcance: 503 antes de qualquer consulta ou escrita. list() segue sem recorte: a emissão de nota resolve a
// classificação por ele (fiscal-document.service.ts).
export class FiscalService {
  private readonly accessScopes: UserAccessScopeReader | undefined;

  constructor(
    private readonly repository: FiscalRepository,
    private readonly groupAuthorizer: FiscalGroupAuthorizer = new DenyFiscalGroupAuthorizer(),
    private readonly yardAuthorizer: FiscalYardAuthorizer = new DenyFiscalYardAuthorizer(),
    private readonly orgAuthorizer: FiscalOrgAuthorizer = new AllowMemoryFiscalOrgAuthorizer(),
    accessScopes?: UserAccessScopeReader,
    private readonly yardBranches?: YardBranchReader,
    private readonly chargeLinks?: FiscalChargeLinkService,
    private readonly cteSequences?: Pick<PrismaCteSequenceRepository, "initialize">,
  ) {
    // Só o repositório em memória (sem banco nem concessões) nasce com o leitor explícito de organização inteira,
    // na convenção da F02; o Prisma de produção recebe os leitores reais em buildPrismaFiscalService.
    this.accessScopes = accessScopes ?? (repository instanceof InMemoryFiscalRepository ? memoryOrganizationScopes : undefined);
  }

  async initializeCteSequence(actor: FiscalActor, body: unknown) {
    if (!actor.permissions.includes("fiscal_config:manage")) {
      throw new FiscalError(403, "FORBIDDEN", "fiscal_config_forbidden", "É necessária permissão para gerir a configuração fiscal.");
    }
    if (!this.cteSequences) {
      await this.orgAuthorizer.assertOrganizationWide(actor);
      throw new FiscalError(503, "FISCAL_SEQUENCE_UNAVAILABLE", "cte_sequence_unavailable", "A numeração de CT-e está indisponível.");
    }
    return this.cteSequences.initialize(actor, body, (tx) => this.orgAuthorizer.assertOrganizationWide(actor, tx));
  }

  list(actor: FiscalActor) {
    return this.repository.list(actor.tenantId);
  }

  // Leitura de GET /fiscal/configuration (B-SEG-ROTAS-ESCOPO-PATIO): regra YARD só do pátio que o
  // ator alcança. Sem fiscal_documents:read, a gestão vê a configuração geral quando alcança a organização
  // inteira, e a configuração de grupo quando é gestora daquele grupo.
  // B-SEG-RECORTE-PATIO (F03): serviceClassifications pelo alcance de filial do helper da F02.
  async listConfigurationForActor(actor: FiscalActor): Promise<FiscalConfiguration> {
    const readsWholeConfiguration = actor.permissions.includes("fiscal_documents:read");
    const { scope, readable } = await this.resolveBranchReach(actor);
    const configuration = await this.list(actor);
    const yardIds = [...new Set(configuration.taxRules.filter((rule) => rule.scopeType === "YARD").map((rule) => rule.yardId!))];
    const visibleYards = this.yardAuthorizer.accessibleYardIds ? await this.yardAuthorizer.accessibleYardIds(actor, yardIds) : new Set<string>();
    const scoped: FiscalConfiguration = {
      ...configuration,
      taxRules: configuration.taxRules.filter((rule) => (rule.scopeType === "YARD" ? visibleYards.has(rule.yardId!) : true)),
      serviceClassifications: configuration.serviceClassifications.filter((classification) => canReadBranchResource(readable, classification.branchId ?? null)), // segrecorte:F03:config predicate
    };
    if (readsWholeConfiguration) return scoped;
    const groupIds = new Set([...scoped.taxRules.map((rule) => rule.economicGroupId), ...scoped.issuerSettings.map((setting) => setting.economicGroupId)].filter((id): id is string => Boolean(id)));
    const manageableGroups = new Set<string>();
    for (const groupId of groupIds) {
      try {
        await this.groupAuthorizer.assertManager(actor, groupId);
        manageableGroups.add(groupId);
      } catch (error) {
        if (!(error instanceof FiscalError) || error.statusCode !== 403) throw error;
      }
    }
    return {
      ...scoped,
      serviceClassifications: scope.organizationWide ? scoped.serviceClassifications : [],
      issuerSettings: scoped.issuerSettings.filter((setting) => setting.scopeType === "TENANT" ? scope.organizationWide : Boolean(setting.economicGroupId && manageableGroups.has(setting.economicGroupId))),
      taxRules: scoped.taxRules.filter((rule) => rule.scopeType === "YARD" || Boolean(rule.economicGroupId && manageableGroups.has(rule.economicGroupId))),
    };
  }

  // Escrita de POST /fiscal/service-classifications (B-SEG-RECORTE-PATIO F03): o portão de alcance roda antes da
  // gravação. Sem filial = classificação GERAL: só a organização inteira grava. Com filial: só a própria filial
  // concedida; pátio concede LEITURA, nunca escrita (PP-SEG-FILIAL-RECURSO "Vê, mas não edita"). Filial alheia e
  // filial inexistente dão a mesma resposta (403 branch_scope_forbidden) para o ator restrito.
  async createServiceClassification(actor: FiscalActor, body: Raw) {
    const { scope } = await this.resolveBranchReach(actor);
    const parsed = parseServiceClassification(body);
    assertCreationRequirements("fiscalServiceClassification", {
      service_code: parsed.serviceCode, description: parsed.description,
      scope: parsed.branchId ?? (parsed.allBranches ? "organization" : undefined), validity: parsed.effectiveFrom,
    });
    const branchId = parsed.branchId ?? null;
    const writable = canWriteFiscalClassification(scope, branchId); // segrecorte:F03:create predicate // segrecorte:F03:null predicate
    if (!writable) throw branchWriteForbidden();
    return this.repository.createServiceClassification({
      tenantId: actor.tenantId,
      createdBy: actor.userId,
      ...parsed,
    });
  }

  async listChargeServiceLinks(actor: FiscalActor, yardId: string) {
    return this.chargeLinkService().list(actor, await this.resolvePersonalScope(actor), yardId);
  }

  async saveChargeServiceLink(actor: FiscalActor, yardId: string, body: Raw) {
    return this.chargeLinkService().save(actor, await this.resolvePersonalScope(actor), yardId, body);
  }

  async recordMunicipalEvidence(actor: FiscalActor, id: string, body: Raw) {
    return this.chargeLinkService().evidence(actor, await this.resolvePersonalScope(actor), id, body);
  }

  async activateServiceClassification(actor: FiscalActor, id: string) {
    return this.chargeLinkService().activate(actor, await this.resolvePersonalScope(actor), id);
  }

  async municipalConfigurationForActor(actor: FiscalActor) {
    if (!this.chargeLinks || !actor.permissions.includes("fiscal_config:manage")) return undefined;
    const scope = await this.resolvePersonalScope(actor);
    const [configurableYards, configuration] = await Promise.all([this.chargeLinks.configurableYards(actor, scope), this.list(actor)]);
    const today = todayBusinessDate(systemFiscalClock());
    const classifications = configuration.serviceClassifications
      .filter((item) => !item.isCte && canWriteFiscalClassification(scope, item.branchId ?? null))
      .map((item) => ({
        item,
        canRecordMunicipalEvidence: canWriteMunicipalEvidence(item),
        canActivate: canActivateMunicipalClassification(item, today) && !configuration.serviceClassifications.some(
          (other) => other.id !== item.id && other.serviceCode === item.serviceCode && other.status !== "RETIRED",
        ),
      }));
    return { configurableYards, classifications };
  }

  private chargeLinkService() {
    if (!this.chargeLinks) throw scopeReaderUnavailable();
    return this.chargeLinks;
  }

  private resolvePersonalScope(actor: FiscalActor) {
    if (!this.accessScopes) throw scopeReaderUnavailable();
    return resolveActorAccessScope(this.accessScopes, actor);
  }

  async createTaxRule(actor: FiscalActor, body: Raw) {
    const parsed = parseTaxRule(body);
    assertCreationRequirements("fiscalTaxRule", { scope: parsed.scopeType, tax_code: parsed.taxCode, rate_percent: parsed.ratePercent, regime: parsed.regime, source: parsed.source, validity: parsed.effectiveFrom });
    if (parsed.scopeType === "GROUP") await this.groupAuthorizer.assertManager(actor, parsed.economicGroupId!);
    if (parsed.scopeType === "YARD") await this.yardAuthorizer.assertAccess(actor, parsed.yardId!);
    return this.repository.createTaxRule({ tenantId: actor.tenantId, createdBy: actor.userId, ...parsed });
  }

  async createIssuerSetting(actor: FiscalActor, body: Raw) {
    const parsed = parseIssuerSetting(body);
    assertCreationRequirements("tenantFiscalSetting", { scope: parsed.scopeType, validity: parsed.effectiveFrom, credential_secret_ref: parsed.credentialSecretRef });
    if (parsed.scopeType === "GROUP") await this.groupAuthorizer.assertManager(actor, parsed.economicGroupId!);
    if (parsed.scopeType === "TENANT") await this.orgAuthorizer.assertOrganizationWide(actor);
    return this.repository.createIssuerSetting({ tenantId: actor.tenantId, createdBy: actor.userId, ...parsed });
  }

  async resolveIssuerSetting(actor: FiscalActor): Promise<TenantFiscalSetting> {
    return selectFiscalIssuerSetting((await this.list(actor)).issuerSettings);
  }

  async resolveDocumentIssuer(tenantId: string, issuerSettingId: string, requireActive = false): Promise<NfseIssuerContext> {
    const setting = await this.repository.findIssuerSettingById(tenantId, issuerSettingId);
    if (!setting || !setting.issuerDocument || !setting.issuerMunicipalityCode) {
      throw new FiscalError(422, "FISCAL_SETTING_PENDING", "document_issuer_unavailable", "The original issuer setting is unavailable for this fiscal document.");
    }
    const today = new Date().toISOString().slice(0, 10);
    if (requireActive && !isPrivateNfseProvider(setting.providerCode) && (setting.status !== "ACTIVE" || !setting.credentialSecretRef || (setting.effectiveFrom && setting.effectiveFrom > today) || (setting.effectiveTo && setting.effectiveTo <= today))) {
      throw new FiscalError(422, "FISCAL_SETTING_PENDING", "issuer_setting_not_active", "The original issuer setting is not active for dispatch.");
    }
    if (!setting.credentialSecretRef) {
      throw new FiscalError(422, "FISCAL_SETTING_PENDING", "document_issuer_unavailable", "The original issuer setting is unavailable for this fiscal document.");
    }
    const providerSelection = privateNfseBinding(setting, tenantId, true);
    return {
      issuerSettingId: setting.id,
      ...(providerSelection ? { providerSelection } : {}),
      document: setting.issuerDocument,
      municipalityCode: setting.issuerMunicipalityCode,
      credentialSecretRef: setting.credentialSecretRef,
    };
  }

  // Alcance de filial do ator para o recurso "classificação de serviço" (helper único da F02). Sem o leitor de
  // escopo — ou sem o leitor de pátios para quem não alcança a organização inteira — falha fechada: 503 antes
  // de qualquer consulta ou escrita, mesmo para ORGANIZATION (R2-RESP E3: proibido o fallback grosseiro).
  private async resolveBranchReach(actor: FiscalActor): Promise<FiscalBranchReach> {
    if (!this.accessScopes) throw scopeReaderUnavailable();
    const scope = await resolveActorAccessScope(this.accessScopes, actor);
    if (scope.organizationWide) {
      return { scope, readable: { organizationWide: true, branchIds: new Set(), includesGlobal: true } };
    }
    if (!this.yardBranches) throw scopeReaderUnavailable();
    return { scope, readable: await resolveReadableBranchResourceScope(scope, this.yardBranches, actor.tenantId) };
  }
}

function branchWriteForbidden(): FiscalError {
  return new FiscalError(403, "FORBIDDEN", "branch_scope_forbidden", "The actor cannot change service classifications of this branch.");
}

function scopeReaderUnavailable(): FiscalError {
  return new FiscalError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
}

// Dinheiro em centavos + percentual decimal convertido para milionésimos: nenhum float participa.
export function calculateIssCents(
  baseAmountCents: bigint,
  rule: Pick<FiscalTaxRule, "status" | "approvedBy" | "approvedAt" | "regime" | "ratePercent" | "effectiveFrom" | "effectiveTo">,
  businessDate: string,
): bigint {
  if (baseAmountCents < 0n) throw new FiscalError(400, "INVALID_FISCAL_AMOUNT", "negative_amount", "Amount must not be negative.");
  if (rule.status !== "ACTIVE" || !rule.approvedBy || !rule.approvedAt) {
    throw new FiscalError(422, "FISCAL_RULE_PENDING", "approved_rule_required", "An approved fiscal rule is required.");
  }
  if (!isIsoCalendarDate(businessDate) || (rule.effectiveFrom && rule.effectiveFrom > businessDate) || (rule.effectiveTo && rule.effectiveTo <= businessDate)) {
    throw new FiscalError(422, "FISCAL_RULE_PENDING", "effective_rule_required", "An effective fiscal rule is required.");
  }
  if (rule.regime === "3") return 0n;
  const rateMillionths = decimalToMillionths(rule.ratePercent);
  const denominator = 100_000_000n;
  return (baseAmountCents * rateMillionths + denominator / 2n) / denominator;
}

// Só versão ACTIVE substitui outra e, entre as não substituídas, ACTIVE tem preferência: DRAFT é
// versão futura e não derruba o emissor vigente (nenhuma versão nasce ativa — RBAC_MATRIX). DRAFT
// única segue resolvida (resolver estrutural, A03 mergeado). ACTIVE+ACTIVE sem supersedes segue 409.
export function selectFiscalIssuerSetting(settings: readonly TenantFiscalSetting[]): TenantFiscalSetting {
  const group = settings.filter((setting) => setting.scopeType === "GROUP");
  if (group.length > 0) return singleCurrentIssuerSetting(group);
  const local = settings.filter((setting) => setting.scopeType === "TENANT");
  if (local.length > 0) return singleCurrentIssuerSetting(local);
  throw new FiscalError(422, "FISCAL_SETTING_PENDING", "issuer_setting_required", "An issuer setting is required.");
}

function singleCurrentIssuerSetting(settings: readonly TenantFiscalSetting[]): TenantFiscalSetting {
  const supersededIds = new Set(settings.filter((setting) => setting.status === "ACTIVE").flatMap((setting) => setting.supersedesSettingId ? [setting.supersedesSettingId] : []));
  const current = settings.filter((setting) => !supersededIds.has(setting.id));
  const active = current.filter((setting) => setting.status === "ACTIVE");
  const pool = active.length > 0 ? active : current;
  if (pool.length !== 1) {
    throw new FiscalError(409, "FISCAL_CONFIGURATION_AMBIGUOUS", "ambiguous_issuer_setting", "Issuer configuration is ambiguous.");
  }
  return pool[0]!;
}

function decimalToMillionths(value: string): bigint {
  if (!/^(?:100(?:\.0{1,6})?|\d{1,2}(?:\.\d{1,6})?)$/.test(value)) {
    throw new FiscalError(400, "INVALID_FISCAL_RATE", "invalid_rate", "Fiscal rate is invalid.");
  }
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
}

const memoryRepository = new InMemoryFiscalRepository();
const memoryChargeLinks = new MemoryFiscalLinkStore(memoryRepository);
export function getMemoryFiscalLinkStore() { return memoryChargeLinks; }
let prismaService: Promise<FiscalService> | undefined;

const memoryOrganizationScopes: UserAccessScopeReader = {
  listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
};

export function createMemoryFiscalService(): FiscalService {
  return new FiscalService(memoryRepository, undefined, undefined, undefined, undefined, undefined,
    new FiscalChargeLinkService(memoryChargeLinks, systemFiscalClock));
}
export function getMemoryFiscalRepositoryForTests(): InMemoryFiscalRepository { return memoryRepository; }
export function resetFiscalRuntimeForTests(): void { memoryRepository.reset(); memoryChargeLinks.reset(); prismaService = undefined; }

function prismaGroupAuthorizer(client: PrismaClient): FiscalGroupAuthorizer {
  const marks = new PrismaGroupManagerMarksReader(client);
  return {
    async assertManager(actor, groupId, tx) {
      if (!actor.email || actor.authType === undefined || actor.authType === "legacy_headers") {
        return new DenyFiscalGroupAuthorizer().assertManager();
      }
      // O ator já veio do middleware; a checagem acima apenas estreita o tipo
      // para a porta do painel, sem reconstruir (e portanto sem forjar) o JWT.
      const managerMarks = await marks.listMarksForActor(actor as import("../auth/types/auth.types.js").AuthenticatedActor, tx);
      if (!managerMarks.some((mark) => mark.groupId === groupId && mark.revokedAt === null)) {
        return new DenyFiscalGroupAuthorizer().assertManager();
      }
    },
  };
}

export function createPrismaFiscalTaxProfileDraft(
  client: PrismaClient,
  actor: FiscalActor,
  draft: FiscalTaxProfileDraft,
): Promise<FiscalTaxRule> {
  return withTenantRls(client, actor.tenantId, async (tx) => {
    if (draft.tenantId !== actor.tenantId || draft.createdBy !== actor.userId ||
        draft.status !== "DRAFT" || draft.effectiveFrom != null || draft.effectiveTo != null) {
      throw new FiscalError(422, "FISCAL_CONFIGURATION_PENDING", "invalid_tax_profile_draft", "Invalid tax profile draft.");
    }
    if (draft.scopeType === "GROUP") {
      if (!draft.economicGroupId || draft.yardId) {
        throw new FiscalError(422, "FISCAL_CONFIGURATION_PENDING", "invalid_tax_profile_draft", "Invalid group tax profile.");
      }
      if (!actor.permissions.includes("fiscal_config:manage")) {
        throw new FiscalError(403, "FORBIDDEN", "fiscal_config_forbidden", "Fiscal configuration permission is required.");
      }
      await prismaGroupAuthorizer(client).assertManager(actor, draft.economicGroupId, tx);
    } else if (draft.scopeType !== "YARD" || draft.taxLevel !== "MUNICIPAL" ||
        !draft.yardId || !await lockFiscalActorScope(tx, actor, draft.yardId) ||
        !canAccessScopedResource(await readEffectiveReachInTx(tx, actor), { yardId: draft.yardId })) {
      throw new FiscalError(404, "FISCAL_SCOPE_NOT_FOUND", "not_found", "Fiscal scope was not found.");
    }
    return new PrismaFiscalRepository(tx, () => draft.createdAt).createTaxProfileDraft(draft);
  });
}

// Fábrica de produção (R2.3): o MESMO client liga o repositório, os autorizadores e os dois leitores do recorte
// de filial; createDefaultFiscalService chama esta builder. Serviço Prisma sem leitor responde 503 (fail-closed).
export function buildPrismaFiscalService(client: PrismaClient): FiscalService {
  const authorizer = prismaGroupAuthorizer(client);
  const scopeReader: UserAccessScopeReader | undefined = new RlsUserAccessScopeRepository(client); // segrecorte:F03 wire
  return new FiscalService(
    new RlsPrismaFiscalRepository(client),
    authorizer,
    new PrismaFiscalYardAuthorizer(client),
    new PrismaFiscalOrgAuthorizer(client),
    scopeReader,
    new RlsYardBranchReader(client),
    new FiscalChargeLinkService(new PrismaFiscalLinkStore(client), systemFiscalClock),
    new PrismaCteSequenceRepository(client),
  );
}

export async function createDefaultFiscalService(): Promise<FiscalService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return createMemoryFiscalService();
  prismaService ??= import("../../database/prisma.js").then(({ prisma }) => buildPrismaFiscalService(prisma));
  return prismaService;
}
