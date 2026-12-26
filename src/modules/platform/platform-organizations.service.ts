import { env } from "../../config/env.js";
import type { ICoreSaasService } from "../core-saas/services/core-saas-service.interface.js";
import { CoreSaasError } from "../core-saas/types/core-saas.types.js";
import { sendCreationInvitation, withCreationInvitation, type CreationInvitationStatus } from "../auth/services/creation-invitation.js";
import { InMemoryBillingProfileRepository, missingFields, type BillingProfileRepository } from "../subscription-billing/billing-profile/billing-profile.js";
import { InMemoryEconomicGroupsRepository } from "../subscription-billing/economic-groups/economic-groups.repository.js";
import { EconomicGroupsService, PLATFORM_ORGANIZATION_SLUG, type GroupDetail } from "../subscription-billing/economic-groups/economic-groups.service.js";
import type { SubscriptionsService } from "../subscription-billing/plans/subscriptions.service.js";
import { createDefaultSubscriptionsService, getMemoryTenantLookupForTests } from "../subscription-billing/subscription-billing.service.js";
import { getMemoryOverviewTenantListForTests } from "../subscription-billing/overview/overview.factory.js";
import { CANONICAL_MODULE_KEYS, PlatformModulesService } from "./platform-modules.service.js";
import {
  InMemoryPlatformOrganizationsRepository,
  normalizedOrganizationName,
  OrganizationGroupNameInvalidError,
  OrganizationGroupNameTakenError,
  OrganizationGroupNotFoundError,
  OrganizationGroupTooManyMembersError,
  OrganizationNameConflictError,
  subscriptionInForce,
  type OrganizationGroupRef,
  type PlatformOrganizationsRepository,
} from "./platform-organizations.repository.js";
import type { CreatePlatformOrganizationResult, CreatePlatformTenantDto, CreateTenantAdminDto, PlatformModule, PlatformOrganization, PlatformOrganizationRecord, ProvisioningStep, UpdatePlatformTenantDto, UpdatePlatformTenantModulesDto, UpdateTenantStatusDto } from "./platform.types.js";
import { provisionDefaultCostCenterForTenant } from "../registry/financial-classifications/financial-classifications.service.js";

export type PlatformOrganizationsServiceResolver = () => Promise<PlatformOrganizationsService>;

/**
 * F20 (CA-F20-2, item 5 do orquestrador de 26/12) — nomeia o admin criado com a organização gestor do grupo que
 * NASCEU JUNTO com ela. Organização que entra em grupo JÁ EXISTENTE nunca chama este porto. O caminho Prisma usa a
 * concessão existente (`EconomicGroupManagersService.grant`): marca + as duas trilhas na mesma transação, com os
 * contextos de RLS da concessão. Em memória o porto fica ausente (o dublê não tem identidades); a prova real é o
 * teste -db.
 */
export type GroupManagerNominator = (input: {
  readonly groupId: string;
  readonly organizationId: string;
  readonly userId: string;
  readonly actorUserId: string;
}) => Promise<void>;

export class PlatformOrganizationsService {
  constructor(
    private readonly organizations: PlatformOrganizationsRepository,
    private readonly groups: EconomicGroupsService,
    private readonly subscriptions: SubscriptionsService,
    private readonly profiles: BillingProfileRepository,
    private readonly core?: ICoreSaasService,
    private readonly registerTenant: (row: PlatformOrganizationRecord) => void = () => undefined,
    private readonly modules = new PlatformModulesService(),
    private readonly provisionDefaultCostCenter: (tenantId: string, actorUserId?: string) => Promise<unknown> = provisionDefaultCostCenterForTenant,
    private readonly nominateGroupManager?: GroupManagerNominator,
  ) {}

  async listTenants(): Promise<PlatformOrganization[]> {
    const groups = await this.groups.listGroups();
    const byTenant = new Map<string, OrganizationGroupRef>();
    for (const group of groups) {
      const detail = await this.groups.getGroup(group.id);
      for (const member of detail.members) byTenant.set(member.tenantId, { id: group.id, name: group.name });
    }
    const result: PlatformOrganization[] = [];
    for (const row of await this.organizations.list()) result.push(await this.toOrganization(row, byTenant.get(row.id) ?? null));
    return result;
  }
  async getTenant(id: string): Promise<PlatformOrganization> { return this.toOrganization(await this.requireTenant(id)); }

  async createTenant(input: CreatePlatformTenantDto, actorUserId: string): Promise<CreatePlatformOrganizationResult> {
    const newGroupName = "name" in input.group ? input.group.name : null;
    const existingGroup = "id" in input.group ? await this.requireGroup(input.group.id) : null;
    await this.assertOrganizationNameAvailable(existingGroup, input.name);
    if (input.plan) await this.assertPlanAvailable(input.plan.code);
    const created = await this.createRecord(input.name, input.group, actorUserId);
    const row = created.organization;
    this.registerTenant(row);

    let costCenter: ProvisioningStep;
    try {
      await this.provisionDefaultCostCenter(row.id, actorUserId);
      costCenter = { status: "done" };
    } catch (error) {
      costCenter = failed(error);
    }

    let group: ProvisioningStep;
    let resolvedGroup: OrganizationGroupRef | null = created.group ?? existingGroup;
    try {
      if (created.group) group = { status: "done" };
      else {
        if (!resolvedGroup) {
          // F20 (CA-F20-2): o grupo que nasce com a organização usa a porta do nascimento (sem `managerIdentityId`);
          // o gestor dele é o admin criado logo abaixo, nomeado na mesma movimentação (item 5 do orquestrador).
          const memoryGroup = await this.groups.createGroupAtBirth({ name: newGroupName!, actorId: actorUserId });
          resolvedGroup = await this.groups.getGroup(memoryGroup.id);
        }
        resolvedGroup = await this.groups.addMember(resolvedGroup.id, { tenantId: row.id, actorId: actorUserId });
        group = { status: "done" };
      }
    } catch (error) { group = failed(error); }

    const profile = await this.runOptional(input.profile, async () => { await this.profiles.upsert(row.id, input.profile!, new Date()); });
    const subscription = await this.runOptional(input.plan, async () => { await this.subscriptions.putSubscription(row.id, { planCode: input.plan!.code, validFrom: new Date() }); });
    let temporaryPassword: string | undefined;
    let invitation: CreationInvitationStatus | undefined;
    let admin: ProvisioningStep;
    if (!input.admin) admin = { status: "skipped" };
    else if (group.status === "failed") admin = { status: "skipped", reason: "group_step_failed" };
    else {
      try {
        if (!this.core) throw new CoreSaasError(503, "SERVICE_UNAVAILABLE", "core_saas_unavailable", "Core SaaS is unavailable.");
        const created = await this.core.createUser({ tenantId: row.id, name: input.admin.name, email: input.admin.email, roles: ["tenant_admin"], actorUserId, ...this.firstManager(actorUserId) });
        // B-USUARIO-CONVITE-EMAIL (CA-04) — o convite nasce na organização NOVA (`row.id`); no modo memória a
        // criação não gera provisória e nada muda.
        if (created.temporaryPassword !== undefined) {
          const invited = withCreationInvitation(created, await sendCreationInvitation({ tenantId: row.id, userId: created.id, actorUserId, active: true }));
          temporaryPassword = invited.temporaryPassword; invitation = invited.invitation.status;
        }
        // F20 (CA-F20-2, item 5 do orquestrador de 26/12) — o admin criado com a organização vira gestor do grupo SÓ
        // quando o grupo nasceu junto (na mesma transação do provisionamento); organização que entra em grupo JÁ
        // EXISTENTE não nomeia ninguém. A nomeação vai pela concessão existente: a marca e as duas trilhas saem de uma
        // transação só, com os contextos de RLS da concessão. Falha aqui marca o passo `admin` como falho (o mesmo
        // tratamento do convite): a recusa é clara e o grupo fica "Em formação" até a nomeação pela porta de gestores.
        if (newGroupName !== null && resolvedGroup && this.nominateGroupManager) {
          await this.nominateGroupManager({ groupId: resolvedGroup.id, organizationId: row.id, userId: created.id, actorUserId });
        }
        admin = { status: "done" };
      } catch (error) { admin = failed(error); }
    }
    const organization = await this.toOrganization(row, resolvedGroup);
    return { organization, provisioning: { group, costCenter, profile, subscription, admin }, ...(temporaryPassword ? { temporaryPassword } : {}), ...(invitation ? { invitation: { status: invitation } } : {}) };
  }

  async updateTenant(id: string, input: UpdatePlatformTenantDto, actorUserId: string): Promise<PlatformOrganization> {
    const current = await this.requireTenant(id); this.assertNotPlatform(current);
    const group = await this.groupOf(current.id); await this.assertOrganizationNameAvailable(group, input.name, current.id);
    try { const changed = await this.organizations.rename(id, input.name, group?.id ?? null, actorUserId); return this.toOrganization(changed!); }
    catch (error) { throw translate(error); }
  }
  async updateTenantStatus(id: string, input: UpdateTenantStatusDto, actorUserId: string): Promise<PlatformOrganization> {
    const current = await this.requireTenant(id); this.assertNotPlatform(current);
    if (current.status === input.status || (current.status !== "active" && input.status === "suspended")) throw new CoreSaasError(422, "UNPROCESSABLE_ENTITY", "invalid_status_transition", "Invalid organization status transition.");
    const changed = await this.organizations.changeStatus(id, input, actorUserId); return this.toOrganization(changed!);
  }
  // B-PLANOS-MODULOS — a leitura diz se a organização tem assinatura em vigor (a regra de `subscriptionInForce`). Se a
  // leitura da assinatura falhar, a rota responde erro: nunca cai para "sem assinatura".
  async listTenantModules(id: string): Promise<PlatformModule[]> {
    const row = await this.requireTenant(id);
    const now = new Date();
    const managedBySubscription = (await this.subscriptions.getHistory(row.id)).some((view) => subscriptionInForce(view.subscription.validTo, now));
    return this.modules.listForTenant({ enabledModules: row.modules, managedBySubscription });
  }
  // B-PLANOS-MODULOS (D-PLANOS-MODULOS-PORTA-REAL, decisão do dono P1 = A) — a plataforma liga e desliga área de UMA
  // organização SEM assinatura em vigor, com trilha; COM assinatura em vigor, quem manda nos módulos é o plano e a porta
  // recusa 409 (quando a assinatura chega, ela substitui a lista inteira). A checagem daqui dá o 409 nos dois modos; a de
  // dentro da transação do repositório (depois da trava da linha) é a que vale sob corrida.
  async updateTenantModules(id: string, input: UpdatePlatformTenantModulesDto, actorUserId: string): Promise<PlatformModule[]> {
    const organization = await this.requireTenant(id);
    this.assertNotPlatform(organization);
    const now = new Date();
    if ((await this.subscriptions.getHistory(organization.id)).some((view) => subscriptionInForce(view.subscription.validTo, now))) throw new CoreSaasError(409, "CONFLICT", "module_change_requires_subscription", "Organization modules change only through the subscription.");
    const wanted = new Set(input.enabledModules);
    const result = await this.organizations.replaceModules(organization.id, CANONICAL_MODULE_KEYS.filter((key) => wanted.has(key)), actorUserId, now);
    if (result.kind === "not_found") throw new CoreSaasError(404, "NOT_FOUND", "platform_tenant_not_found", "Platform tenant not found.");
    if (result.kind === "subscription_in_force") throw new CoreSaasError(409, "CONFLICT", "module_change_requires_subscription", "Organization modules change only through the subscription.");
    return this.modules.listForTenant({ enabledModules: result.organization.modules, managedBySubscription: false });
  }
  async createTenantAdminUser(id: string, input: CreateTenantAdminDto, actorUserId: string) {
    const row = await this.requireTenant(id); this.assertNotPlatform(row);
    if (row.status !== "active") throw new CoreSaasError(400, "BAD_REQUEST", "inactive_tenant", "Organization is not active.");
    if (!this.core) throw new CoreSaasError(503, "SERVICE_UNAVAILABLE", "core_saas_unavailable", "Core SaaS is unavailable.");
    const user = await this.core.createUser({ tenantId: id, name: input.name, email: input.email, roles: ["tenant_admin"], actorUserId, ...this.firstManager(actorUserId) });
    const base = { user: { id: user.id, name: user.name, email: user.email } };
    if (user.temporaryPassword === undefined) return base;
    const invited = withCreationInvitation(user, await sendCreationInvitation({ tenantId: id, userId: user.id, actorUserId, active: true }));
    return { ...base, invitation: invited.invitation, ...(invited.temporaryPassword ? { temporaryPassword: invited.temporaryPassword } : {}) };
  }

  // B-SEG-ADMIN-ESCOPO — os dois caminhos do console pedem o alcance do primeiro gestor; o store só o grava se a
  // organização ainda não tiver ninguém ativo com alcance total. O ator da plataforma segue para a auditoria.
  private firstManager(platformActorUserId: string) { return { firstManagerScope: "organization", platformActorUserId } as const; }
  private async createRecord(name: string, group: CreatePlatformTenantDto["group"], actorUserId: string) { try { return await this.organizations.create({ name, group, actorUserId }); } catch (error) { throw translate(error); } }
  private async requireTenant(id: string) { const row = await this.organizations.findById(id); if (!row) throw new CoreSaasError(404, "NOT_FOUND", "platform_tenant_not_found", "Platform tenant not found."); return row; }
  private async requireGroup(id: string) { try { return await this.groups.getGroup(id); } catch { throw new CoreSaasError(404, "NOT_FOUND", "group_not_found", "Economic group not found."); } }
  private assertNotPlatform(row: PlatformOrganizationRecord) { if (row.slug === "platform") throw new CoreSaasError(422, "UNPROCESSABLE_ENTITY", "platform_organization", "The platform organization cannot be changed here."); }
  private async assertPlanAvailable(code: string) { const row = (await this.subscriptions.getPlansSummary()).find((plan) => plan.code === code && plan.currentVersion); if (!row) throw new CoreSaasError(422, "UNPROCESSABLE_ENTITY", "plan_not_found", "Plan is unavailable."); }
  private async assertOrganizationNameAvailable(group: GroupDetail | null, name: string, exceptId?: string) { if (!group) return; const wanted = normalizedOrganizationName(name); for (const member of group.members) { if (member.tenantId === exceptId) continue; const row = await this.organizations.findById(member.tenantId); if (row && normalizedOrganizationName(row.name) === wanted) throw new CoreSaasError(409, "CONFLICT", "organization_name_conflict", "Organization name already exists in this group."); } }
  private async runOptional<T>(value: T | undefined, run: () => Promise<void>): Promise<ProvisioningStep> { if (value === undefined) return { status: "skipped" }; try { await run(); return { status: "done" }; } catch (error) { return failed(error); } }
  private async groupOf(id: string): Promise<GroupDetail | null> { for (const group of await this.groups.listGroups()) { const detail = await this.groups.getGroup(group.id); if (detail.members.some((member) => member.tenantId === id)) return detail; } return null; }
  private async toOrganization(row: PlatformOrganizationRecord, knownGroup?: OrganizationGroupRef | null): Promise<PlatformOrganization> {
    const group = knownGroup === undefined ? await this.groupOf(row.id) : knownGroup;
    const setup = await organizationSetup(row.id, this.subscriptions, this.profiles, this.core);
    return { id: row.id, name: row.name, slug: row.slug, status: row.status === "active" ? "active" : row.status === "pending" ? "pending" : "suspended", createdAt: row.createdAt.toISOString(), system: row.slug === "platform", group: group ? { id: group.id, name: group.name } : null, setup };
  }
}

export async function organizationSetup(id: string, subscriptions: SubscriptionsService, profiles: BillingProfileRepository, core?: ICoreSaasService) {
  const missing: string[] = [];
  try { if (!(await subscriptions.getSubscription(id))) missing.push("plan"); } catch { missing.push("plan"); }
  try { const users = core ? await core.listUsersForTenant(id) : []; if (!users.some((user) => user.status === "active" && user.roles.includes("tenant_admin"))) missing.push("admin"); } catch { missing.push("admin"); }
  try { if (missingFields(await profiles.find(id)).length > 0) missing.push("profile"); } catch { missing.push("profile"); }
  return { complete: missing.length === 0, missing };
}

let memoryService: PlatformOrganizationsService | undefined;
let prismaService: { readonly client: unknown; readonly core: ICoreSaasService | undefined; readonly value: Promise<PlatformOrganizationsService> } | undefined;
export async function createDefaultPlatformOrganizationsService(core?: ICoreSaasService): Promise<PlatformOrganizationsService> {
  if (env.CORE_SAAS_PERSISTENCE === "prisma") {
    const database = await import("../../database/prisma.js");
    const client = (globalThis as { prisma?: typeof database.prisma }).prisma ?? database.prisma;
    if (!prismaService || prismaService.client !== client || prismaService.core !== core) {
      prismaService = { client, core, value: createPrismaService(core, client) };
    }
    return prismaService.value;
  }
  if (!memoryService) {
    const repository = new InMemoryPlatformOrganizationsRepository();
    const groupRepository = new InMemoryEconomicGroupsRepository();
    const directory = { getTenant: async (id: string) => { const row = await repository.findById(id); return row ? { id: row.id, slug: row.slug, name: row.name } : null; }, listTenantIds: async () => (await repository.list()).map((row) => row.id) };
    memoryService = new PlatformOrganizationsService(repository, new EconomicGroupsService(groupRepository, directory), await createDefaultSubscriptionsService(), new InMemoryBillingProfileRepository(), core, (row) => { getMemoryTenantLookupForTests().upsert({ id: row.id, slug: row.slug }); getMemoryOverviewTenantListForTests().upsert({ tenantId: row.id, tenantName: row.name, slug: row.slug }); });
  }
  return memoryService;
}
async function createPrismaService(core: ICoreSaasService | undefined, client: typeof import("../../database/prisma.js")["prisma"]) {
  const [repositoryModule, groupsModule, tenantsModule, groupsServiceModule, trailModule, subscriptionsModule, plansModule, tenantLookupModule, modulesWriterModule, profileModule] = await Promise.all([
    import("./platform-organizations-prisma.repository.js"),
    import("../subscription-billing/economic-groups/economic-groups.prisma.js"),
    import("../subscription-billing/overview/tenant-list.prisma.js"),
    import("../subscription-billing/economic-groups/economic-groups.service.js"),
    import("../subscription-billing/overview/overview.trail.js"),
    import("../subscription-billing/plans/subscriptions-prisma.repository.js"),
    import("../subscription-billing/plans/plans-prisma.repository.js"),
    import("../subscription-billing/plans/tenant-lookup.prisma.js"),
    import("../subscription-billing/plans/tenant-modules.prisma.js"),
    import("../subscription-billing/statements/statement.prisma-runtime.js"),
  ]);
  const tenantList = new tenantsModule.PrismaOverviewTenantList(client);
  const directory = {
    async getTenant(id: string) {
      const row = (await tenantList.listTenants()).find((tenant) => tenant.tenantId === id);
      return row ? { id: row.tenantId, name: row.tenantName, slug: row.slug ?? "" } : null;
    },
    async listTenantIds() {
      return (await tenantList.listTenants()).map((tenant) => tenant.tenantId);
    },
  };
  const groups = new groupsServiceModule.EconomicGroupsService(
    new groupsModule.PrismaEconomicGroupsRepository(client),
    directory,
    () => new Date(),
    trailModule.membershipAuditBuilder,
  );
  const subscriptions = new (await import("../subscription-billing/plans/subscriptions.service.js")).SubscriptionsService(
    new subscriptionsModule.PrismaSubscriptionsRepository(client),
    new plansModule.PrismaPlansRepository(client),
    new tenantLookupModule.PrismaTenantLookup(client),
    new modulesWriterModule.PrismaTenantModulesWriter(client),
  );
  // F20 (CA-F20-2, item 5) — a nomeação do admin criador como gestor do grupo que nasce junto vai pela concessão
  // existente (`EconomicGroupManagersService.grant` sobre o repositório Prisma): conferências, marca e as duas
  // trilhas numa transação só, com os contextos de RLS da concessão.
  const [managersServiceModule, managersPrismaModule] = await Promise.all([
    import("../subscription-billing/economic-groups/economic-group-managers.service.js"),
    import("../subscription-billing/economic-groups/economic-group-managers.prisma.js"),
  ]);
  const managers = new managersServiceModule.EconomicGroupManagersService(new managersPrismaModule.PrismaEconomicGroupManagersRepository(client));
  const nominateGroupManager: GroupManagerNominator = async (input) => {
    await managers.grant({
      groupId: input.groupId,
      organizationId: input.organizationId,
      userId: input.userId,
      actorTenantId: PLATFORM_ORGANIZATION_SLUG,
      actorUserId: input.actorUserId,
    });
  };
  return new PlatformOrganizationsService(
    new repositoryModule.PrismaPlatformOrganizationsRepository(client),
    groups,
    subscriptions,
    new profileModule.PrismaBillingProfileRepository(client),
    core,
    undefined,
    undefined,
    undefined,
    nominateGroupManager,
  );
}
function failed(error: unknown): ProvisioningStep { return { status: "failed", reason: reasonOf(error) }; }
function reasonOf(error: unknown): string { return typeof error === "object" && error !== null && "reason" in error && typeof error.reason === "string" ? error.reason : typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : "step_failed"; }
function translate(error: unknown): Error {
  if (error instanceof OrganizationNameConflictError) return new CoreSaasError(409, "CONFLICT", "organization_name_conflict", "Organization name already exists in this group.");
  if (error instanceof OrganizationGroupNotFoundError) return new CoreSaasError(404, "NOT_FOUND", "group_not_found", "Economic group not found.");
  if (error instanceof OrganizationGroupNameInvalidError) return new CoreSaasError(422, "UNPROCESSABLE_ENTITY", "name_invalid", "Economic group name is invalid.");
  if (error instanceof OrganizationGroupNameTakenError) return new CoreSaasError(409, "CONFLICT", "group_name_exists", "Economic group name already exists.");
  if (error instanceof OrganizationGroupTooManyMembersError) return new CoreSaasError(422, "UNPROCESSABLE_ENTITY", "too_many_members", "Economic group has too many organizations.");
  return error instanceof Error ? error : new Error("organization operation failed");
}
