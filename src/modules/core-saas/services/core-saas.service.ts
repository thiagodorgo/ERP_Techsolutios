import {
  DEFAULT_ROLES,
  ORGANIZATION_VIEW_ROLE,
  assertAssignableRole,
  getRolePermissions,
  isValidRole,
  isValidPermission,
  listRoleDefinitions,
  type Permission,
  type Role,
  type RoleDefinition,
  validateRole,
} from "../permissions/catalog.js";
import { assertIndividualGrantActor, assertIndividualPermissionHeld, buildIndividualGrantPolicy, grantRequiresExpiration, restoredGrantPermissions, grantUpdateRestoredPermissions } from "../permissions/individual-grant-policy.js";
import {
  CoreSaasError,
  FINANCIAL_ADJUSTMENT_ACTIONS,
  financialAuditActorLabel,
  isFinancialCancellation,
  type FinancialAuditFilters,
  type FinancialAuditQuery,
  type FinancialAuditPage,
  type AuditEvent,
  type AuthenticatedActor,
  type CreateTenantInput,
  type CreateUserInput,
  type GrantedUserAccess,
  type GrantUserAccessInput,
  type ListTenantOptions,
  type LoginCandidate,
  type SetOrganizationViewInput,
  type Tenant,
  type TenantMembership,
  type UpdateUserInput,
  type User,
  type UserPermissionGrant,
  type UpsertUserPermissionGrantInput,
} from "../types/core-saas.types.js";
import { MAX_LOGIN_CANDIDATES } from "../../auth/anonymous-login.constants.js";
import {
  InMemoryCoreSaasStore,
  type CoreSaasStore,
} from "../store/core-saas.store.js";
import {
  TENANT_ADMIN_ROLE,
  assertOrganizationViewTargetBelowActor,
  assertRoleAssignmentWithinHierarchy,
  assertRoleSnapshot,
  assertSelfChangeAllowed,
  assertTargetBelowActor,
  assertTenantAdminAssignmentAllowed,
  lastTenantAdminError,
  removesActiveTenantAdmin,
} from "./tenant-admin-guard.js";
import { toUserAuditSnapshot } from "./user-audit-snapshot.js";
import { isSamePerson } from "../access-scope/user-access-scope.js";

// B-O6R-01 — modelo de identidade em memória (espelho do prisma: auth_identities +
// auth_identity_links + trilha). `attachedVia` espelha a coluna `attached_via` (opção A da
// terceira armadilha — proveniência na linha do vínculo).
type MemoryIdentityLink = {
  readonly id: string;
  identityId: string;
  readonly tenantId: string;
  readonly userId: string;
  attachedVia: "backfill" | "religacao" | "desvinculo";
  readonly createdAt: Date;
};

type MemoryIdentityLinkEvent = {
  readonly id: string;
  readonly linkId: string;
  readonly fromIdentityId: string | null;
  readonly toIdentityId: string;
  readonly event: "backfill" | "religacao" | "desvinculo";
  readonly tenantId: string;
  readonly userId: string;
  readonly occurredAt: Date;
};

export class CoreSaasRegistry {
  private tenantSequence = 0;
  private userSequence = 0;
  private auditSequence = 0;
  private identitySequence = 0;
  private permissionGrantSequence = 0;
  private readonly permissionGrants = new Map<string, UserPermissionGrant>();
  private readonly identities = new Map<string, { readonly id: string; readonly createdAt: Date }>();
  private readonly identityLinksByPair = new Map<string, MemoryIdentityLink>();
  private readonly identityLinkEvents: MemoryIdentityLinkEvent[] = [];

  constructor(private readonly store: CoreSaasStore = new InMemoryCoreSaasStore()) {}

  reset(): void {
    this.store.clear();
    this.tenantSequence = 0;
    this.userSequence = 0;
    this.auditSequence = 0;
    this.identitySequence = 0;
    this.permissionGrantSequence = 0;
    this.permissionGrants.clear();
    this.identities.clear();
    this.identityLinksByPair.clear();
    this.identityLinkEvents.length = 0;
  }

  createTenant(input: CreateTenantInput, actor?: AuthenticatedActor): Tenant {
    const name = input.name.trim();

    if (!name) {
      throw new CoreSaasError(
        400,
        "BAD_REQUEST",
        "tenant_name_required",
        "Tenant name is required.",
      );
    }

    const tenant: Tenant = {
      id: nextId("ten", ++this.tenantSequence),
      name,
      document: input.document?.trim() || undefined,
      status: input.status ?? "active",
      modules: uniqueStrings(input.modules ?? []),
      createdAt: new Date(),
    };

    const savedTenant = this.store.saveTenant(tenant);

    this.recordAudit({
      action: "tenant.created",
      actor_user_id: actor?.userId ?? "system",
      tenant_id: savedTenant.id,
      metadata: {
        tenantId: savedTenant.id,
      },
    });

    return savedTenant;
  }

  listTenants(options: ListTenantOptions = {}): Tenant[] {
    return this.store.listTenants(options);
  }

  listTenantsForTenant(
    tenantId: string,
    options: ListTenantOptions = {},
  ): Tenant[] {
    assertTenantId(tenantId);

    return this.store
      .listTenants(options)
      .filter((tenant) => tenant.id === tenantId);
  }

  getTenantForActor(tenantId: string, actorTenantId: string): Tenant {
    assertTenantId(actorTenantId);

    if (tenantId !== actorTenantId) {
      throw accessDeniedAcrossTenants();
    }

    const tenant = this.store.findTenantById(tenantId);

    if (!tenant) {
      throw notFound("tenant_not_found", `Tenant not found: ${tenantId}`);
    }

    return tenant;
  }

  createUser(input: CreateUserInput, actor?: AuthenticatedActor): User {
    if (actor && input.tenantId !== actor.tenantId) {
      throw accessDeniedAcrossTenants();
    }

    const tenant = this.store.findTenantById(input.tenantId);

    if (!tenant) {
      throw notFound("tenant_not_found", `Tenant not found: ${input.tenantId}`);
    }

    if (tenant.status !== "active") {
      throw new CoreSaasError(
        400,
        "BAD_REQUEST",
        "inactive_tenant",
        "Cannot create users for inactive tenants.",
      );
    }

    const name = input.name.trim();

    if (!name) {
      throw new CoreSaasError(
        400,
        "BAD_REQUEST",
        "user_name_required",
        "User name is required.",
      );
    }

    const email = input.email.trim().toLowerCase();

    if (!isEmail(email)) {
      throw new CoreSaasError(
        400,
        "BAD_REQUEST",
        "invalid_user_email",
        "User email is invalid.",
      );
    }

    if (input.roles.length === 0) {
      throw new CoreSaasError(
        400,
        "BAD_REQUEST",
        "user_role_required",
        "User must have at least one role.",
      );
    }

    // B-O6R-01 (Ω6R-SEC-001) — ponto de validação do CREATE (memória): a MESMA allowlist do
    // caminho prisma. Papel de plataforma → 403 role_not_assignable.
    const roles = uniqueRoles(
      input.roles.map((role) => assertAssignableRole(this.validateRole(role))),
    );

    assertTenantAdminAssignmentAllowed({ actorRoles: actor?.roles, currentRoles: [], nextRoles: roles });
    assertRoleAssignmentWithinHierarchy({ actorRoles: actor?.roles, currentRoles: [], nextRoles: roles });

    // B-USERS-ACESSO-SEG (S6, ajuste 9 da crítica) — espelho do índice único (tenant_id, email) do
    // caminho Prisma: e-mail repetido na MESMA organização → 409, nada é gravado. Outra organização
    // aceita o mesmo e-mail (o e-mail nunca decide entre organizações).
    if (this.store.listUsersByEmail(email).some((existing) => existing.tenantId === tenant.id)) {
      throw new CoreSaasError(
        409,
        "CONFLICT",
        "user_email_conflict",
        "A user with this email already exists in this organization.",
      );
    }

    const user: User = {
      id: nextId("usr", ++this.userSequence),
      tenantId: tenant.id,
      name,
      email,
      roles,
      branchIds: uniqueStrings(input.branchIds ?? []),
      teams: [],
      status: input.status ?? "active",
      createdAt: new Date(),
    };

    const savedUser = this.store.saveUser(user);

    // B-O6R-01 (§3.4) — criação de usuário cria identidade + vínculo + evento 'backfill' na
    // mesma operação (espelho do caminho prisma).
    this.ensureIdentityLinkForPair(savedUser.tenantId, savedUser.id);

    this.recordAudit({
      action: "user.created",
      actor_user_id: actor?.userId ?? "system",
      tenant_id: savedUser.tenantId,
      metadata: {
        userId: savedUser.id,
      },
    });

    return savedUser;
  }

  grantUserAccess(
    input: GrantUserAccessInput,
    actor: AuthenticatedActor,
  ): GrantedUserAccess {
    if (input.tenantId !== actor.tenantId) throw accessDeniedAcrossTenants();
    assertRoleAssignmentWithinHierarchy({ actorRoles: actor.roles, currentRoles: [], nextRoles: ["field_technician"] });
    throw new CoreSaasError(
      404,
      "NOT_FOUND",
      "login_not_found_in_group",
      "Não há login com este e-mail no grupo.",
    );
  }

  updateUser(input: UpdateUserInput, actor?: AuthenticatedActor): User {
    assertTenantId(input.tenantId);

    const user = this.store.findUserById(input.userId);

    // Tenant-scoped resolution: a user outside the actor's tenant is reported as
    // not_found (404) so we never leak the existence of another tenant's resource.
    if (!user || user.tenantId !== input.tenantId) {
      throw notFound("user_not_found", `User not found: ${input.userId}`);
    }

    const hasName = input.name !== undefined;
    const hasRoles = input.roles !== undefined;
    const hasStatus = input.status !== undefined;

    if (!hasName && !hasRoles && !hasStatus) {
      throw new CoreSaasError(
        400,
        "BAD_REQUEST",
        "user_update_empty",
        "At least one field is required to update the user.",
      );
    }

    let name = user.name;

    if (hasName) {
      name = (input.name ?? "").trim();

      if (!name) {
        throw new CoreSaasError(
          400,
          "BAD_REQUEST",
          "user_name_required",
          "User name is required.",
        );
      }
    }

    let roles = user.roles;

    if (hasRoles) {
      const providedRoles = input.roles ?? [];

      if (providedRoles.length === 0) {
        throw new CoreSaasError(
          400,
          "BAD_REQUEST",
          "user_role_required",
          "User must have at least one role.",
        );
      }

      roles = uniqueRoles(providedRoles.map((role) => this.validateUserRole(role)));
    }

    let status = user.status;

    if (hasStatus) {
      if (input.status !== "active" && input.status !== "inactive") {
        throw new CoreSaasError(
          400,
          "BAD_REQUEST",
          "invalid_user_status",
          "User status must be active or inactive.",
        );
      }

      status = input.status;
    }

    // B-USERS-ACESSO-SEG (S3) — a trava do administrador, a mesma decisão do caminho Prisma. Aqui a
    // leitura e a gravação são síncronas (nada se intercala entre a contagem e o save).
    const current = { status: user.status, isTenantAdmin: user.roles.includes(TENANT_ADMIN_ROLE) };
    const next = { status, isTenantAdmin: roles.includes(TENANT_ADMIN_ROLE) };

    assertSelfChangeAllowed({
      isSelf: isSamePerson(actor?.userId, user.id),
      requestedStatus: hasStatus ? input.status : undefined,
      current,
      next,
    });

    assertTenantAdminAssignmentAllowed({ actorRoles: actor?.roles, currentRoles: user.roles, nextRoles: hasRoles ? roles : undefined });
    assertRoleAssignmentWithinHierarchy({ actorRoles: actor?.roles, currentRoles: user.roles, nextRoles: hasRoles ? roles : undefined });
    assertTargetBelowActor({ actorRoles: actor?.roles, isSelf: isSamePerson(actor?.userId, user.id), currentRoles: user.roles, heldPermissionKeys: [], changesName: name !== user.name, changesStatus: status !== user.status, nextRoles: hasRoles ? roles : undefined });

    if (removesActiveTenantAdmin(current, next)) {
      const otherActiveAdmins = this.store
        .listUsersByTenant(user.tenantId)
        .filter(
          (candidate) =>
            candidate.id !== user.id &&
            candidate.status === "active" &&
            candidate.roles.includes(TENANT_ADMIN_ROLE),
        ).length;

      if (otherActiveAdmins === 0) {
        throw lastTenantAdminError();
      }
    }

    assertRoleSnapshot(input.expectedRoles, user.roles);

    const updatedUser: User = {
      ...user,
      name,
      roles,
      status,
    };

    const savedUser = this.store.saveUser(updatedUser);

    // B-USERS-ACESSO-SEG (S8) — antes/depois por lista permitida (nome, status, papéis).
    this.recordAudit({
      action: "user.updated",
      actor_user_id: actor?.userId ?? "system",
      tenant_id: savedUser.tenantId,
      metadata: {
        userId: savedUser.id,
        before: toUserAuditSnapshot(user),
        after: toUserAuditSnapshot(savedUser),
      },
    });

    return savedUser;
  }

  // B-USERS-CONCESSAO-PAINEL (§2.3, passos 3 a 7 e 9) — a concessão estreita no registro em memória: a MESMA regra do
  // caminho Prisma, síncrona (nada se intercala, por isso não há trava). Um papel só, constante do servidor; o resto dos
  // papéis, o nome e o status nunca mudam aqui. `updateUser` não é chamado.
  setOrganizationView(input: SetOrganizationViewInput, actor?: AuthenticatedActor): User {
    assertTenantId(input.tenantId);

    const user = this.store.findUserById(input.userId);

    if (!user || user.tenantId !== input.tenantId) { // B-USERS-CONCESSAO:xt
      throw notFound("user_not_found", `User not found: ${input.userId}`);
    }

    assertOrganizationViewTargetBelowActor({ actorRoles: actor?.roles, isSelf: isSamePerson(actor?.userId, user.id), targetRoles: user.roles, targetPermissionKeys: [] });

    const has = user.roles.includes(ORGANIZATION_VIEW_ROLE);

    if (has === input.granted) return user; // B-USERS-CONCESSAO:idempotente

    if (!input.granted && user.roles.length === 1) {
      throw organizationViewLastRoleError(); // B-USERS-CONCESSAO:ultimo-papel
    }

    assertAssignableRole(ORGANIZATION_VIEW_ROLE);

    const roles = input.granted
      ? [...user.roles, ORGANIZATION_VIEW_ROLE]
      : user.roles.filter((role) => role !== ORGANIZATION_VIEW_ROLE);
    const savedUser = this.store.saveUser({ ...user, roles });

    // Antes/depois pela mesma lista permitida do `user.updated` (nome, status, papéis), mais o `change`.
    this.recordAudit({ // B-USERS-CONCESSAO:audita
      action: "user.updated",
      actor_user_id: actor?.userId ?? "system",
      tenant_id: savedUser.tenantId,
      metadata: {
        userId: savedUser.id,
        before: toUserAuditSnapshot(user),
        after: toUserAuditSnapshot(savedUser),
        change: input.granted ? "organization_view.granted" : "organization_view.revoked",
      },
    });

    return savedUser;
  }

  listUsersByTenant(tenantId: string): User[] {
    assertTenantId(tenantId);

    return this.store.listUsersByTenant(tenantId);
  }

  listUsersForTenant(tenantId: string): User[] {
    return this.listUsersByTenant(tenantId);
  }

  // B-O6R-01 (Ω6R-TEN-001) — `listTenantsForUserEmail` foi REMOVIDA também aqui: o e-mail nunca
  // decide entre organizações (I1). Os métodos abaixo espelham o caminho prisma.

  // Leitura pré-autenticação (login sem organização). O teto é o mesmo da função elevada
  // (MAX_LOGIN_CANDIDATES + 1 = a linha sentinela do teto). A memória não modela credenciais —
  // o filtro "credencial existente" é do caminho prisma; aqui a senha decide no passo seguinte.
  listLoginCandidates(email: string): LoginCandidate[] {
    const normalizedEmail = email.trim().toLowerCase();

    if (!normalizedEmail) {
      return [];
    }

    return this.store
      .listUsersByEmail(normalizedEmail)
      .filter((user) => {
        if (user.status !== "active") {
          return false;
        }

        const tenant = this.store.findTenantById(user.tenantId);

        return tenant?.status === "active";
      })
      .sort((a, b) => a.tenantId.localeCompare(b.tenantId))
      .slice(0, MAX_LOGIN_CANDIDATES + 1)
      .map((user) => ({ tenantId: user.tenantId, userId: user.id }));
  }

  // Normalização preguiçosa do par (tenant, user) — cria identidade + vínculo + evento
  // 'backfill' quando o par ainda não tem vínculo. Par inexistente → null (fail-closed).
  registerProvisionedTenant(tenant: Tenant): void {
    this.store.saveTenant(tenant);
  }

  findLinkedIdentityForUser(pair: { readonly tenantId: string; readonly userId: string }): string | null {
    return this.identityLinksByPair.get(pairKey(pair.tenantId, pair.userId))?.identityId ?? null;
  }

  resolveIdentityForUser(actor: { readonly tenantId: string; readonly userId: string }): string | null {
    const user = this.store.findUserById(actor.userId);

    if (!user || user.tenantId !== actor.tenantId) {
      return null;
    }

    return this.ensureIdentityLinkForPair(actor.tenantId, actor.userId);
  }

  listTenantsForIdentity(actor: { readonly tenantId: string; readonly userId: string }): TenantMembership[] {
    const identityId = this.resolveIdentityForUser(actor);

    if (!identityId) {
      return [];
    }

    const memberships: TenantMembership[] = [];

    for (const link of this.identityLinksByPair.values()) {
      if (link.identityId !== identityId) {
        continue;
      }

      const user = this.store.findUserById(link.userId);

      if (!user || user.status !== "active") {
        continue;
      }

      const tenant = this.store.findTenantById(link.tenantId);

      if (!tenant || tenant.status !== "active") {
        continue;
      }

      memberships.push({ tenant, user });
    }

    return memberships.sort((a, b) => a.tenant.id.localeCompare(b.tenant.id));
  }

  findMembershipForIdentity(
    actor: { readonly tenantId: string; readonly userId: string },
    requestedTenantId: string,
  ): TenantMembership | null {
    // C8 — normaliza SOMENTE o par do token corrente; jamais o usuário da organização pedida.
    const identityId = this.resolveIdentityForUser(actor);

    if (!identityId) {
      return null;
    }

    const link =
      [...this.identityLinksByPair.values()].find(
        (candidate) =>
          candidate.tenantId === requestedTenantId && candidate.identityId === identityId,
      ) ?? null;

    if (!link) {
      return null;
    }

    const user = this.store.findUserById(link.userId);

    if (!user || user.status !== "active") {
      return null;
    }

    const tenant = this.store.findTenantById(link.tenantId);

    if (!tenant || tenant.status !== "active") {
      return null;
    }

    return { tenant, user, mustChangePassword: false };
  }

  private ensureIdentityLinkForPair(tenantId: string, userId: string): string {
    const key = pairKey(tenantId, userId);
    const existing = this.identityLinksByPair.get(key);

    if (existing) {
      return existing.identityId;
    }

    const identityId = nextId("idn", ++this.identitySequence);
    const link: MemoryIdentityLink = {
      id: nextId("lnk", this.identitySequence),
      identityId,
      tenantId,
      userId,
      attachedVia: "backfill",
      createdAt: new Date(),
    };

    this.identities.set(identityId, { id: identityId, createdAt: new Date() });
    this.identityLinksByPair.set(key, link);
    this.identityLinkEvents.push({
      id: nextId("evt", this.identityLinkEvents.length + 1),
      linkId: link.id,
      fromIdentityId: null,
      toIdentityId: identityId,
      event: "backfill",
      tenantId,
      userId,
      occurredAt: new Date(),
    });

    return identityId;
  }

  getUserForTenant(userId: string, tenantId: string): User {
    assertTenantId(tenantId);

    const user = this.store.findUserById(userId);

    if (!user || user.tenantId !== tenantId) {
      throw notFound("user_not_found", `User not found: ${userId}`);
    }

    return user;
  }

  listUserPermissionGrants(userId: string, tenantId: string): UserPermissionGrant[] {
    this.getUserForTenant(userId, tenantId);
    return [...this.permissionGrants.values()]
      .filter((grant) => grant.userId === userId)
      .sort((left, right) => left.permission.localeCompare(right.permission));
  }

  upsertUserPermissionGrant(
    input: UpsertUserPermissionGrantInput,
    actor: AuthenticatedActor,
  ): UserPermissionGrant {
    if (actor.tenantId !== input.tenantId) throw accessDeniedAcrossTenants();
    this.getUserForTenant(input.userId, input.tenantId);
    const permission = input.permission.trim();
    const reason = input.reason.trim();
    const startsAt = input.startsAt ?? new Date();
    const expiresAt = input.expiresAt ?? null;
    if (!isValidPermission(permission)) {
      throw new CoreSaasError(400, "BAD_REQUEST", "unknown_permission", "Unknown permission.");
    }
    if (!reason) throw new CoreSaasError(400, "BAD_REQUEST", "grant_reason_required", "Reason is required.");
    if (input.effect === "allow" && expiresAt === null && grantRequiresExpiration(input)) {
      throw new CoreSaasError(400, "BAD_REQUEST", "allow_expiration_required", "Allow grants involving money require an expiration.");
    }
    if (Number.isNaN(startsAt.getTime()) || (expiresAt && (Number.isNaN(expiresAt.getTime()) || expiresAt <= startsAt))) {
      throw new CoreSaasError(400, "BAD_REQUEST", "invalid_grant_validity", "Invalid grant validity.");
    }
    assertIndividualGrantActor(actor, input.userId, false);
    const accessPolicy = buildIndividualGrantPolicy({ ...input, permission }, actor, false);
    const key = `${input.tenantId}:${input.userId}:${permission}:${input.effect}`;
    const previous = this.permissionGrants.get(key);
    const now = new Date();
    const grant: UserPermissionGrant = {
      id: previous?.id ?? nextId("upg", ++this.permissionGrantSequence),
      userId: input.userId,
      permission,
      accessPolicy,
      effect: input.effect,
      startsAt,
      expiresAt,
      revokedAt: null,
      reason,
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
    };
    if (previous && (previous.effect === "deny" || previous.accessPolicy?.deny.length)) {
      const target = this.getUserForTenant(input.userId, input.tenantId);
      const profile = target.status === "active" ? target.roles.flatMap(getRolePermissions) : null;
      const unmasked = grantUpdateRestoredPermissions(previous, grant, profile, this.listUserPermissionGrants(input.userId, input.tenantId), now);
      for (const permission of unmasked) assertIndividualPermissionHeld(actor, permission, false);
    }
    this.permissionGrants.set(key, grant);
    this.recordAudit({
      action: "user_permission_grant.upserted",
      actor_user_id: actor.userId,
      tenant_id: input.tenantId,
      metadata: {
        before: previous ? memoryPermissionGrantAuditSnapshot(previous) : null,
        after: memoryPermissionGrantAuditSnapshot(grant),
      },
    });
    return grant;
  }

  revokeUserPermissionGrant(grantId: string, tenantId: string, actor: AuthenticatedActor, userId?: string, reason?: string): void {
    if (actor.tenantId !== tenantId) throw accessDeniedAcrossTenants();
    const entry = [...this.permissionGrants.entries()].find(
      ([key, grant]) => key.startsWith(`${tenantId}:`) && grant.id === grantId && grant.revokedAt === null,
    );
    // A liberação tem de ser da pessoa nomeada: sem `userId` não há como conferir a titularidade, e a
    // revogação responde como a liberação que não existe (fail-closed), nunca a de outra pessoa.
    if (!entry || entry[1].userId !== userId) throw notFound("grant_not_found", "Grant not found.");
    const [key, grant] = entry;
    assertIndividualGrantActor(actor, grant.userId, false);
    if (grant.effect === "deny") {
      assertIndividualPermissionHeld(actor, grant.permission, false);
    }
    if (grant.accessPolicy?.deny.length) {
      const target = this.getUserForTenant(grant.userId, tenantId);
      const profile = target.status === "active" ? target.roles.flatMap(getRolePermissions) : null;
      const restored = restoredGrantPermissions(grant, profile, this.listUserPermissionGrants(grant.userId, tenantId));
      for (const permission of restored) assertIndividualPermissionHeld(actor, permission, false);
    }
    const revoked = { ...grant, revokedAt: new Date(), updatedAt: new Date() };
    this.permissionGrants.set(key, revoked);
    this.recordAudit({
      action: "user_permission_grant.revoked",
      actor_user_id: actor.userId,
      tenant_id: tenantId,
      metadata: {
        before: memoryPermissionGrantAuditSnapshot(grant),
        after: memoryPermissionGrantAuditSnapshot(revoked),
        restoreReason: reason ?? null,
      },
    });
  }

  listRoles(): RoleDefinition[] {
    return listRoleDefinitions();
  }

  getRoleDefinition(role: string): RoleDefinition {
    const normalizedRole = this.validateRole(role);

    return {
      role: normalizedRole,
      permissions: [...getRolePermissions(normalizedRole)],
    };
  }

  isValidRole(role: string): boolean {
    return isValidRole(role);
  }

  // B-O6R-01 (Ω6R-SEC-001, "500→400 de carona") — papel fora do catálogo vira CoreSaasError 400
  // invalid_role (era Error cru). A allowlist de atribuição não vive aqui (getRoleDefinition lê
  // papéis de plataforma legitimamente); vive nos caminhos de create/update.
  validateRole(role: string): Role {
    if (!isValidRole(role)) {
      throw new CoreSaasError(
        400,
        "BAD_REQUEST",
        "invalid_role",
        `Invalid role: ${role}`,
      );
    }

    return validateRole(role);
  }

  // B-O6R-01 (Ω6R-SEC-001) — ponto de validação do UPDATE (memória): mesma allowlist do create.
  private validateUserRole(role: string): Role {
    if (!isValidRole(role)) {
      throw new CoreSaasError(
        400,
        "BAD_REQUEST",
        "invalid_role",
        `Invalid role: ${role}`,
      );
    }

    return assertAssignableRole(validateRole(role));
  }

  roleHasPermission(role: Role, permission: Permission): boolean {
    return getRolePermissions(role).includes(permission);
  }

  getAuditEventsForTenant(tenantId: string): AuditEvent[] {
    assertTenantId(tenantId);

    return this.store.listAuditEventsByTenant(tenantId);
  }

  listFinancialAuditActorIds(tenantId: string, filters: FinancialAuditFilters): readonly string[] {
    return [...new Set(this.filterFinancialAuditEvents(tenantId, filters).map((event) => event.actor_user_id))];
  }

  private filterFinancialAuditEvents(tenantId: string, filters: FinancialAuditFilters): AuditEvent[] {
    assertTenantId(tenantId);
    return this.store.listAuditEventsByTenant(tenantId).filter((event) =>
      (FINANCIAL_ADJUSTMENT_ACTIONS.some((action) => action === event.action) || isFinancialCancellation(event)) &&
      (!filters.action || event.action === filters.action) &&
      (!filters.actorId || event.actor_user_id === filters.actorId) &&
      (!filters.from || event.timestamp >= filters.from) &&
      (!filters.to || event.timestamp <= filters.to),
    );
  }

  getFinancialAuditEvents(tenantId: string, query: FinancialAuditQuery): FinancialAuditPage {
    const visibleActors = new Set(query.visibleActorIds);
    const rows = this.filterFinancialAuditEvents(tenantId, query)
      .filter((event) => visibleActors.has(event.actor_user_id))
      .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime() || b.id.localeCompare(a.id));
    return {
      total: rows.length,
      events: rows.slice(query.offset, query.offset + query.limit).map((event) => {
        const user = this.store.findUserById(event.actor_user_id);
        return { ...event, actorLabel: financialAuditActorLabel(event.actor_user_id, user?.tenantId === tenantId ? user.name : undefined) };
      }),
    };
  }

  recordAudit(input: Omit<AuditEvent, "id" | "timestamp">): AuditEvent {
    const event: AuditEvent = {
      ...input,
      id: nextId("aud", ++this.auditSequence),
      timestamp: new Date(),
    };

    return this.store.saveAuditEvent(event);
  }
}

export { DEFAULT_ROLES };

function memoryPermissionGrantAuditSnapshot(grant: UserPermissionGrant) {
  return {
    userId: grant.userId,
    permission: grant.permission,
    effect: grant.effect,
    startsAt: grant.startsAt.toISOString(),
    expiresAt: grant.expiresAt?.toISOString() ?? null,
    revoked: grant.revokedAt !== null,
    reason: grant.reason,
    accessPolicy: grant.accessPolicy ?? null,
  };
}

function assertTenantId(tenantId: string): void {
  if (!tenantId.trim()) {
    throw new CoreSaasError(
      403,
      "FORBIDDEN",
      "tenant_required",
      "Tenant context is required.",
    );
  }
}

function accessDeniedAcrossTenants(): CoreSaasError {
  return new CoreSaasError(
    403,
    "FORBIDDEN",
    "tenant_access_denied",
    "Cross-tenant access is denied.",
  );
}

function notFound(reason: string, message: string): CoreSaasError {
  return new CoreSaasError(404, "NOT_FOUND", reason, message);
}

// B-USERS-CONCESSAO-PAINEL (§4.1) — retirar a visão de quem só tem ela deixaria o usuário sem papel. O `reason` é o
// mesmo do conjunto vazio no PATCH; o status é o 422 do contrato da rota estreita.
function organizationViewLastRoleError(): CoreSaasError {
  return new CoreSaasError(422, "UNPROCESSABLE_ENTITY", "user_role_required", "User must have at least one role.");
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function uniqueRoles(values: readonly Role[]): Role[] {
  return [...new Set(values)];
}

function isEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function nextId(prefix: string, sequence: number): string {
  return `${prefix}_${sequence.toString().padStart(6, "0")}`;
}

function pairKey(tenantId: string, userId: string): string {
  return `${tenantId}::${userId}`;
}
