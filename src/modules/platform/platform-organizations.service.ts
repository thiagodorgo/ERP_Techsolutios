import { env } from "../../config/env.js";
import type { ICoreSaasService } from "../core-saas/services/core-saas-service.interface.js";
import { CoreSaasError } from "../core-saas/types/core-saas.types.js";
import { sendCreationInvitation, withCreationInvitation, type CreationInvitationStatus } from "../auth/services/creation-invitation.js";
import { InMemoryBillingProfileRepository, missingFields, type BillingProfileRepository } from "../subscription-billing/billing-profile/billing-profile.js";
import { EconomicGroupsService, normalizeGroupName, type GroupDetail } from "../subscription-billing/economic-groups/economic-groups.service.js";
import { SubscriptionBillingError } from "../subscription-billing/plans/plan-types.js";
import type { ManagerAccess } from "../subscription-billing/economic-groups/economic-group-managers.repository.js";
import type { SubscriptionsService } from "../subscription-billing/plans/subscriptions.service.js";
import { createDefaultSubscriptionsService, getMemoryTenantLookupForTests } from "../subscription-billing/subscription-billing.service.js";
import { getMemoryOverviewEconomicGroupsForTests, getMemoryOverviewTenantListForTests } from "../subscription-billing/overview/overview.factory.js";
import { coreSaasService } from "../core-saas/core-saas-singleton.js";
import { MemoryCoreSaasAdapter } from "../core-saas/services/memory-core-saas.adapter.js";
import { readMemoryLinkedAccounts } from "../subscription-billing/economic-groups/economic-groups.repository.js";
import { firstAccountRequired } from "./platform-tenants.validator.js";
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
  ) {}

  async listTenants(): Promise<PlatformOrganization[]> {
    const groups = await this.groups.listGroups();
    const byTenant = new Map<string, OrganizationGroupRef>();
    for (const group of groups) {
      const detail = await this.groupIfPresent(group.id);
      for (const member of detail?.members ?? []) byTenant.set(member.tenantId, { id: group.id, name: group.name });
    }
    const result: PlatformOrganization[] = [];
    for (const row of await this.organizations.list()) result.push(await this.toOrganization(row, byTenant.get(row.id) ?? null));
    return result;
  }
  async getTenant(id: string): Promise<PlatformOrganization> { return this.toOrganization(await this.requireTenant(id)); }

  async createTenant(input: CreatePlatformTenantDto, actorUserId: string): Promise<CreatePlatformOrganizationResult & { readonly access?: readonly ManagerAccess[] }> {
    const organizationName = input.name.trim();
    if (!organizationName) throw new CoreSaasError(400, "BAD_REQUEST", "invalid_field", "name is required.");
    const newGroupName = "name" in input.group ? normalizeGroupName(input.group.name) : null;
    if (!input.admin) throw firstAccountRequired();
    if (newGroupName !== null) await this.groups.assertNameAvailable(newGroupName);
    const existingGroup = "id" in input.group ? await this.requireGroup(input.group.id) : null;
    await this.assertOrganizationNameAvailable(existingGroup, organizationName);
    if (input.plan) await this.assertPlanAvailable(input.plan.code);
    const created = await this.createRecord(organizationName, existingGroup ? { id: existingGroup.id } : null, actorUserId);
    const row = created.organization;
    this.registerTenant(row);

    let costCenter: ProvisioningStep;
    try {
      await this.provisionDefaultCostCenter(row.id, actorUserId);
      costCenter = { status: "done" };
    } catch (error) {
      costCenter = failed(error);
    }

    let access: Awaited<ReturnType<EconomicGroupsService["completeInitialManagerAccess"]>>["access"] | undefined;
    let resolvedGroup: OrganizationGroupRef | null = created.group;
    let group: ProvisioningStep = resolvedGroup ? { status: "done" } : { status: "skipped" };
    if (existingGroup && !resolvedGroup) {
      try {
        resolvedGroup = await this.groups.addMember(existingGroup.id, { tenantId: row.id, actorId: actorUserId });
        group = { status: "done" };
      } catch (error) {
        group = failed(error);
      }
    }

    const profile = await this.runOptional(input.profile, async () => { await this.profiles.upsert(row.id, input.profile!, new Date()); });
    const subscription = await this.runOptional(input.plan, async () => { await this.subscriptions.putSubscription(row.id, { planCode: input.plan!.code, validFrom: new Date() }); });
    let temporaryPassword: string | undefined;
    let invitation: CreationInvitationStatus | undefined;
    let adminUserId: string | undefined;
    let admin: ProvisioningStep = { status: "skipped" };
    if (input.admin && group.status !== "failed") {
      try {
        if (!this.core) throw new CoreSaasError(503, "SERVICE_UNAVAILABLE", "core_saas_unavailable", "Core SaaS is unavailable.");
        const administrator = await this.core.createUser({
          tenantId: row.id, name: input.admin.name, email: input.admin.email,
          roles: ["tenant_admin"], actorUserId, ...this.firstManager(actorUserId),
        });
        if (newGroupName !== null) {
          try {
            const createdGroup = await this.groups.createGroup({ name: newGroupName, tenantIds: [row.id], actorId: actorUserId });
            resolvedGroup = createdGroup;
            ({ access } = await this.groups.completeInitialManagerAccess(createdGroup.id, createdGroup.managerId));
            group = { status: "done" };
          } catch (error) {
            group = failed(error);
            throw error;
          }
        }
        if (administrator.temporaryPassword !== undefined) {
          const invited = withCreationInvitation(administrator, await sendCreationInvitation({ tenantId: row.id, userId: administrator.id, actorUserId, active: true }));
          temporaryPassword = invited.temporaryPassword;
          invitation = invited.invitation.status;
          adminUserId = administrator.id;
        }
        admin = { status: "done" };
      } catch (error) {
        admin = failed(error);
        if (newGroupName !== null && group.status === "skipped") group = { status: "failed", reason: "first_account_required" };
      }
    } else if (input.admin && group.status === "failed") {
      admin = { status: "skipped", reason: "group_step_failed" };
    }
    const organization = await this.toOrganization(row, resolvedGroup);
    return { organization, provisioning: { group, costCenter, profile, subscription, admin }, ...(access ? { access } : {}), ...(temporaryPassword ? { temporaryPassword } : {}), ...(invitation ? { invitation: { status: invitation } } : {}), ...(adminUserId ? { adminUserId } : {}) };
  }

  async updateTenant(id: string, input: UpdatePlatformTenantDto, actorUserId: string): Promise<PlatformOrganization> {
    const current = await this.requireTenant(id); this.assertNotPlatform(current);
    const group = await this.groupOf(current.id); await this.assertOrganizationNameAvailable(group, input.name, current.id);
    try { const changed = await this.organizations.rename(id, input.name, group?.id ?? null, actorUserId); this.registerTenant(changed!); return this.toOrganization(changed!); }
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
    if (input.accessScope !== "ORGANIZATION") throw new CoreSaasError(422, "UNPROCESSABLE_ENTITY", "access_scope_required", "Selecione empresa inteira.");
    const user = await this.core.createUser({ tenantId: id, name: input.name, email: input.email, roles: ["tenant_admin"], actorUserId, platformActorUserId: actorUserId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
    const access = await this.groups.nominateIfFirst(row.id, user.id, actorUserId);
    const base = { user: { id: user.id, name: user.name, email: user.email }, ...(access ? { access } : {}) };
    if (user.temporaryPassword === undefined) return base;
    const invited = withCreationInvitation(user, await sendCreationInvitation({ tenantId: id, userId: user.id, actorUserId, active: true }));
    return { ...base, invitation: invited.invitation, ...(invited.temporaryPassword ? { temporaryPassword: invited.temporaryPassword } : {}) };
  }

  // B-SEG-ADMIN-ESCOPO — o cadastro inicial conserva o bootstrap do primeiro gestor.
  private firstManager(platformActorUserId: string) { return { firstManagerScope: "organization", platformActorUserId } as const; }
  private async createRecord(name: string, group: { readonly id: string } | null, actorUserId: string) { try { return await this.organizations.create({ name, group, actorUserId }); } catch (error) { throw translate(error); } }
  private async requireTenant(id: string) { const row = await this.organizations.findById(id); if (!row) throw new CoreSaasError(404, "NOT_FOUND", "platform_tenant_not_found", "Platform tenant not found."); return row; }
  private async requireGroup(id: string) { try { return await this.groups.getGroup(id); } catch { throw new CoreSaasError(404, "NOT_FOUND", "group_not_found", "Economic group not found."); } }
  private assertNotPlatform(row: PlatformOrganizationRecord) { if (row.slug === "platform") throw new CoreSaasError(422, "UNPROCESSABLE_ENTITY", "platform_organization", "The platform organization cannot be changed here."); }
  private async assertPlanAvailable(code: string) { const row = (await this.subscriptions.getPlansSummary()).find((plan) => plan.code === code && plan.currentVersion); if (!row) throw new CoreSaasError(422, "UNPROCESSABLE_ENTITY", "plan_not_found", "Plan is unavailable."); }
  private async assertOrganizationNameAvailable(group: GroupDetail | null, name: string, exceptId?: string) { if (!group) return; const wanted = normalizedOrganizationName(name); for (const member of group.members) { if (member.tenantId === exceptId) continue; const row = await this.organizations.findById(member.tenantId); if (row && normalizedOrganizationName(row.name) === wanted) throw new CoreSaasError(409, "CONFLICT", "organization_name_conflict", "Organization name already exists in this group."); } }
  private async runOptional<T>(value: T | undefined, run: () => Promise<void>): Promise<ProvisioningStep> { if (value === undefined) return { status: "skipped" }; try { await run(); return { status: "done" }; } catch (error) { return failed(error); } }
  private async groupOf(id: string): Promise<GroupDetail | null> {
    for (const group of await this.groups.listGroups()) {
      const detail = await this.groupIfPresent(group.id);
      if (detail?.members.some((member) => member.tenantId === id)) return detail;
    }
    return null;
  }
  // O grupo pode ter sido excluído depois de entrar na lista; as demais falhas sobem.
  private async groupIfPresent(id: string): Promise<GroupDetail | null> {
    try {
      return await this.groups.getGroup(id);
    } catch (error) {
      if (error instanceof SubscriptionBillingError && error.reason === "group_not_found") return null;
      throw error;
    }
  }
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
    const groupRepository = getMemoryOverviewEconomicGroupsForTests();
    const registry = core instanceof MemoryCoreSaasAdapter ? core : coreSaasService;
    const directory = {
      async getTenant(id: string) {
        const row = await repository.findById(id);
        if (row) return { id: row.id, slug: row.slug, name: row.name };
        const tenant = (await getMemoryOverviewTenantListForTests().listTenants()).find((item) => item.tenantId === id);
        return tenant ? { id, slug: tenant.slug ?? "", name: tenant.tenantName } : null;
      },
      async listTenantIds() {
        const tenants = await getMemoryOverviewTenantListForTests().listTenants();
        return tenants.map((row) => row.tenantId);
      },
    };
    memoryService = new PlatformOrganizationsService(
      repository,
      new EconomicGroupsService(groupRepository, directory),
      await createDefaultSubscriptionsService(),
      new InMemoryBillingProfileRepository(),
      core,
      (row) => {
        registry.registerProvisionedTenant({
          id: row.id, name: row.name, status: row.status === "active" ? "active" : "inactive",
          modules: row.modules, createdAt: row.createdAt,
        });
        groupRepository.registerAccountReader(row.id, (tenantId) => readMemoryLinkedAccounts(registry, tenantId));
        getMemoryTenantLookupForTests().upsert({ id: row.id, slug: row.slug });
        getMemoryOverviewTenantListForTests().upsert({ tenantId: row.id, tenantName: row.name, slug: row.slug });
      },
    );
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
  return new PlatformOrganizationsService(
    new repositoryModule.PrismaPlatformOrganizationsRepository(client),
    groups,
    subscriptions,
    new profileModule.PrismaBillingProfileRepository(client),
    core,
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
