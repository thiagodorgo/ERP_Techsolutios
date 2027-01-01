import type { RoleDefinition } from "../permissions/catalog.js";
import { CoreSaasError } from "../types/core-saas.types.js";
import type {
  AuditEvent,
  AuthenticatedActor,
  CreateTenantInput,
  CreateUserInput,
  FinancialAuditFilters,
  FinancialAuditPage,
  FinancialAuditQuery,
  GrantedUserAccess,
  GrantUserAccessInput,
  ListTenantOptions,
  LegacyRoleUsage,
  LegacyUserSummary,
  LoginCandidate,
  Tenant,
  TenantMembership,
  SetOrganizationViewInput,
  UpdateUserInput,
  User,
  UserPermissionGrant,
  UpsertUserPermissionGrantInput,
} from "../types/core-saas.types.js";
import type { AuthenticatedActor as AuthJwtActor } from "../../auth/types/auth.types.js";
import { CoreSaasRegistry } from "./core-saas.service.js";
import { TENANT_ADMIN_ROLE } from "./tenant-admin-guard.js";
import { getMemoryUserAccessScopeStoreForTests } from "./user-access-scope.service.js";
import type { ICoreSaasService } from "./core-saas-service.interface.js";
import { provisionDefaultCostCenterInMemory } from "../../registry/financial-classifications/financial-classifications.service.js";

export class MemoryCoreSaasAdapter implements ICoreSaasService {
  constructor(
    private readonly registry: CoreSaasRegistry,
    private readonly provisionDefaultCostCenter: (tenantId: string, actorUserId?: string) => Promise<unknown> = provisionDefaultCostCenterInMemory,
  ) {}

  registerProvisionedTenant(tenant: Tenant): void {
    this.registry.registerProvisionedTenant(tenant);
  }

  findLinkedIdentityForUser(pair: { readonly tenantId: string; readonly userId: string }): string | null {
    return this.registry.findLinkedIdentityForUser(pair);
  }

  async createTenant(input: CreateTenantInput, actor?: AuthenticatedActor): Promise<Tenant> {
    const tenant = this.registry.createTenant(input, actor);
    await this.provisionDefaultCostCenter(tenant.id, actor?.userId);
    return tenant;
  }

  async listTenantsForTenant(tenantId: string, options?: ListTenantOptions): Promise<Tenant[]> {
    return this.registry.listTenantsForTenant(tenantId, options);
  }

  async getTenantForActor(tenantId: string, actorTenantId: string): Promise<Tenant> {
    return this.registry.getTenantForActor(tenantId, actorTenantId);
  }

  async createUser(input: CreateUserInput, actor?: AuthenticatedActor): Promise<User> {
    if (input.firstManagerScope && !input.roles.includes(TENANT_ADMIN_ROLE)) {
      throw new CoreSaasError(422, "UNPROCESSABLE_ENTITY", "first_manager_scope_requires_admin", "Organization-wide scope at creation requires the administrator role.");
    }
    if (!input.firstManagerScope) {
      const user = this.registry.createUser(input, actor);
      if (input.platformActorUserId && input.scopes?.length) {
        await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: user.tenantId, userId: user.id, actorUserId: user.id, scopes: input.scopes });
      }
      return user;
    }

    const user = this.registry.createUser(input, actor);
    await this.grantFirstManagerScope(user);
    return user;
  }

  // B-SEG-ADMIN-ESCOPO — espelho do store Prisma: só o primeiro gestor ativo da organização nasce com ORGANIZATION.
  private async grantFirstManagerScope(user: User): Promise<void> {
    const scopes = getMemoryUserAccessScopeStoreForTests();

    for (const other of this.registry.listUsersForTenant(user.tenantId)) {
      if (other.status !== "active") continue;
      const rows = await scopes.listByUserForTenant(other.id, user.tenantId);
      if (rows.some((row) => row.scope_type === "ORGANIZATION")) return;
    }

    await scopes.replace({
      tenantId: user.tenantId,
      userId: user.id,
      actorUserId: user.id,
      scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
    });
  }

  async grantUserAccess(
    input: GrantUserAccessInput,
    actor: AuthenticatedActor,
  ): Promise<GrantedUserAccess> {
    return this.registry.grantUserAccess(input, actor);
  }

  async updateUser(input: UpdateUserInput, actor?: AuthenticatedActor): Promise<User> {
    return this.registry.updateUser(input, actor);
  }

  async setOrganizationView(input: SetOrganizationViewInput, actor?: AuthenticatedActor): Promise<User> {
    return this.registry.setOrganizationView(input, actor);
  }

  async listUsersForTenant(tenantId: string): Promise<User[]> {
    return this.registry.listUsersForTenant(tenantId);
  }

  async listPendingInvitationUserIds(_tenantId: string): Promise<readonly string[]> {
    return [];
  }

  async listExpiredInvitationUserIds(_tenantId: string, _userIds: readonly string[]): Promise<readonly string[]> {
    return [];
  }

  async listUsersWithSecondFactor(): Promise<readonly string[] | undefined> {
    return undefined;
  }

  async listLegacyUserSummariesForTenant(_tenantId: string): Promise<LegacyUserSummary[]> {
    return [];
  }

  async listLegacyRoleUsage(): Promise<readonly LegacyRoleUsage[]> {
    return [];
  }

  async listUsersWithAdjustments(tenantId: string, visibleUserIds: readonly string[], at: Date): Promise<readonly string[]> {
    return visibleUserIds.filter((id) => this.registry.listUserPermissionGrants(id, tenantId).some((grant) =>
      grant.revokedAt === null && grant.startsAt <= at && (grant.expiresAt === null || grant.expiresAt > at)));
  }

  async getUserForTenant(userId: string, tenantId: string): Promise<User> {
    return this.registry.getUserForTenant(userId, tenantId);
  }

  async listUserPermissionGrants(userId: string, tenantId: string): Promise<UserPermissionGrant[]> {
    return this.registry.listUserPermissionGrants(userId, tenantId);
  }

  async upsertUserPermissionGrant(
    input: UpsertUserPermissionGrantInput,
    actor: AuthenticatedActor,
  ): Promise<UserPermissionGrant> {
    return this.registry.upsertUserPermissionGrant(input, actor);
  }

  async revokeUserPermissionGrant(
    grantId: string,
    tenantId: string,
    actor: AuthenticatedActor,
    _reason?: string,
    userId?: string,
  ): Promise<void> {
    this.registry.revokeUserPermissionGrant(grantId, tenantId, actor, userId, _reason);
  }

  async listRoles(): Promise<RoleDefinition[]> {
    return this.registry.listRoles();
  }

  async getRoleDefinition(role: string): Promise<RoleDefinition> {
    return this.registry.getRoleDefinition(role);
  }

  async listLoginCandidates(email: string): Promise<LoginCandidate[]> {
    return this.registry.listLoginCandidates(email);
  }

  async listTenantsForIdentity(actor: AuthJwtActor): Promise<TenantMembership[]> {
    return this.registry.listTenantsForIdentity(actor);
  }

  async findMembershipForIdentity(
    actor: AuthJwtActor,
    requestedTenantId: string,
  ): Promise<TenantMembership | null> {
    return this.registry.findMembershipForIdentity(actor, requestedTenantId);
  }

  async resolveIdentityForUser(actor: {
    readonly tenantId: string;
    readonly userId: string;
  }): Promise<string | null> {
    return this.registry.resolveIdentityForUser(actor);
  }

  async getAuditEventsForTenant(tenantId: string): Promise<AuditEvent[]> {
    return this.registry.getAuditEventsForTenant(tenantId);
  }

  async listFinancialAuditActorIds(tenantId: string, filters: FinancialAuditFilters): Promise<readonly string[]> {
    return this.registry.listFinancialAuditActorIds(tenantId, filters);
  }

  async getFinancialAuditEvents(tenantId: string, query: FinancialAuditQuery): Promise<FinancialAuditPage> {
    return this.registry.getFinancialAuditEvents(tenantId, query);
  }
}
