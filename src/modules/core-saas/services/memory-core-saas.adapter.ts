import type { RoleDefinition } from "../permissions/catalog.js";
import type {
  AuditEvent,
  AuthenticatedActor,
  CreateTenantInput,
  CreateUserInput,
  GrantedUserAccess,
  GrantUserAccessInput,
  ListTenantOptions,
  LegacyUserSummary,
  LoginCandidate,
  Tenant,
  TenantMembership,
  UpdateUserInput,
  User,
  UserPermissionGrant,
  UpsertUserPermissionGrantInput,
} from "../types/core-saas.types.js";
import type { AuthenticatedActor as AuthJwtActor } from "../../auth/types/auth.types.js";
import { CoreSaasRegistry } from "./core-saas.service.js";
import type { ICoreSaasService } from "./core-saas-service.interface.js";
import { provisionDefaultCostCenterForTenant } from "../../registry/financial-classifications/financial-classifications.service.js";

export class MemoryCoreSaasAdapter implements ICoreSaasService {
  constructor(
    private readonly registry: CoreSaasRegistry,
    private readonly provisionDefaultCostCenter: (tenantId: string, actorUserId?: string) => Promise<unknown> = provisionDefaultCostCenterForTenant,
  ) {}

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
    return this.registry.createUser(input, actor);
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

  async listUsersForTenant(tenantId: string): Promise<User[]> {
    return this.registry.listUsersForTenant(tenantId);
  }

  async listLegacyUserSummariesForTenant(_tenantId: string): Promise<LegacyUserSummary[]> {
    return [];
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
  ): Promise<void> {
    this.registry.revokeUserPermissionGrant(grantId, tenantId, actor);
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
}
