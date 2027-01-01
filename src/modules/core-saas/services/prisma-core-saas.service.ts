import { assertNotLiveGroupManager, isLiveGroupManager, type UserWriteActor } from "./group-manager-guard.js";
import {
  assertAssignableRole,
  getRolePermissions,
  isValidRole,
  listRoleDefinitions,
  type Permission,
  type Role,
  type RoleDefinition,
  validateRole,
  isValidPermission,
} from "../permissions/catalog.js";
import { assertIndividualGrantActor, assertIndividualPermissionHeld, buildIndividualGrantPolicy, grantRequiresExpiration, readScreenGrantPolicy, restoredGrantPermissions, grantUpdateRestoredPermissions } from "../permissions/individual-grant-policy.js";
import { createPersistentAuthorizationResolver } from "../middleware/persistent-rbac-context.middleware.js";
import { assertRoleAssignmentWithinHierarchy, assertTenantAdminAssignmentAllowed, targetNotManageableError } from "./tenant-admin-guard.js";
import { PrismaCoreSaasStore, mapTenantFromPrisma, mapUserFromPrisma } from "../store/prisma-core-saas.store.js";
import {
  EmailInGroupError,
  LoginAmbiguousInGroupError,
  LoginNotFoundInGroupError,
} from "./group-peer-probe.js";
import { grantEndedByGroupExit, grantEndedOutsideGroup } from "./grant-group-guard.js";
import type { AsyncCoreSaasStore } from "../store/async-core-saas.store.js";
import {
  CoreSaasError,
  FINANCIAL_ADJUSTMENT_ACTIONS,
  financialAuditActorLabel,
  type FinancialAuditFilters,
  type FinancialAuditQuery,
  type FinancialAuditPage,
  type AuditEvent,
  type AuthenticatedActor,
  type CreateTenantInput,
  type CreateUserInput,
  type CreatedUser,
  type GrantedUserAccess,
  type GrantUserAccessInput,
  type LegacyRoleUsage,
  type LegacyUserSummary,
  type ListTenantOptions,
  type LoginCandidate,
  type SetOrganizationViewInput,
  type Tenant,
  type TenantMembership,
  type UpdateUserInput,
  type User,
  type UserStatus,
  type UserPermissionGrant,
  type UpsertUserPermissionGrantInput,
} from "../types/core-saas.types.js";
import type { Prisma, PrismaClient } from "@prisma/client";

import { assertWriterSeesTarget, readWriterAndTargetReach, writerManagesTarget } from "../access-scope/effective-reach.js";
import type { AuthenticatedActor as AuthJwtActor } from "../../auth/types/auth.types.js";
import { isCpfUniqueViolation } from "../../account/personal-data.store.js";
import { IdentityLinkRepository } from "../../auth/repositories/identity-link.repository.js";
import { hashPassword } from "../../auth/services/password.service.js";
import { generateInitialPassword } from "../../authority/authority-password.js";
import { withTenantRls } from "../../../database/rls.js";
import { UserPermissionGrantRepository } from "../repositories/user-permission-grant.repository.js";
import { legacyUserReconciliationListQuery } from "../../legacy-import/legacy-user-reconciliation-prisma.repository.js";
import { provisionDefaultCostCenterForTenant } from "../../registry/financial-classifications/financial-classifications.service.js";

export class PrismaCoreSaasService {
  // B-USERS-ACESSO-SEG (P-SEG-2) — `identityClient` é o client dos fluxos de identidade (listagem de
  // organizações, troca de organização, normalização do par). Opcional: em produção é o global
  // (src/database/prisma.ts); o teste passa o papel efêmero NOSUPERUSER NOBYPASSRLS para medir sob RLS.
  constructor(
    private readonly store: AsyncCoreSaasStore = new PrismaCoreSaasStore(),
    private readonly identityClient?: PrismaClient,
    private readonly provisionDefaultCostCenter: (tenantId: string, actorUserId?: string) => Promise<unknown> = provisionDefaultCostCenterForTenant,
  ) {}

  private async identityPrisma(): Promise<PrismaClient> {
    return this.identityClient ?? (await import("../../../database/prisma.js")).prisma;
  }

  async createTenant(
    input: CreateTenantInput,
    actor?: AuthenticatedActor,
  ): Promise<Tenant> {
    const name = input.name.trim();

    if (!name) {
      throw new CoreSaasError(
        400,
        "BAD_REQUEST",
        "tenant_name_required",
        "Tenant name is required.",
      );
    }

    const tenant = await this.store.createTenant({
      ...input,
      name,
      modules: uniqueStrings(input.modules ?? []),
      actorUserId: actor?.userId,
    });

    await this.provisionDefaultCostCenter(tenant.id, actor?.userId);

    return tenant;
  }

  async listTenants(options: ListTenantOptions = {}): Promise<Tenant[]> {
    return this.store.listTenants(options);
  }

  async listTenantsForTenant(
    tenantId: string,
    options: ListTenantOptions = {},
  ): Promise<Tenant[]> {
    assertTenantId(tenantId);

    return this.store.listTenantsForTenant(tenantId, options);
  }

  async getTenantForActor(
    tenantId: string,
    actorTenantId: string,
  ): Promise<Tenant> {
    assertTenantId(actorTenantId);

    if (tenantId !== actorTenantId) {
      throw accessDeniedAcrossTenants();
    }

    const tenant = await this.store.findTenantById(tenantId);

    if (!tenant) {
      throw notFound("tenant_not_found", `Tenant not found: ${tenantId}`);
    }

    return tenant;
  }

  async createUser(
    input: CreateUserInput,
    actor?: AuthenticatedActor,
  ): Promise<CreatedUser> {
    if (actor && input.tenantId !== actor.tenantId) {
      throw accessDeniedAcrossTenants();
    }

    const tenant = await this.store.findTenantById(input.tenantId);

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

    // B-O6R-01 (Ω6R-SEC-001) — ponto de validação do CREATE (prisma): allowlist fechada por
    // construção. Papel de plataforma → 403 role_not_assignable, antes de tocar o store.
    const roles = uniqueRoles(
      input.roles.map((role) => assertAssignableRole(this.validateRole(role))),
    );

    assertTenantAdminAssignmentAllowed({ actorRoles: actor?.roles, currentRoles: [], nextRoles: roles });
    assertRoleAssignmentWithinHierarchy({ actorRoles: actor?.roles, currentRoles: [], nextRoles: roles });

    // B-USERS-ACESSO-SEG (S2, Achado 1 + UEM-01) — o usuário novo nasce com uma senha PROVISÓRIA: o store grava
    // só o hash, com a marca "trocar no próximo acesso" (P1), na MESMA transação da criação; a provisória em
    // claro volta UMA vez, no 201 (`temporaryPassword`), e não fica em lugar nenhum. O scrypt roda antes da
    // transação (fica curta). Sem canal de e-mail ligado (ajuste 8): a tela mostra a provisória ao admin.
    const temporaryPassword = generateInitialPassword();
    const password = await hashPassword(temporaryPassword);

    // B-USERS-ACESSO-SEG (S6, ajuste 9 da crítica) — e-mail repetido na MESMA organização é recusado
    // pelo índice único (tenant_id, email), que também resolve a corrida de duas criações
    // simultâneas. O 409 sai sem a mensagem do banco (antes, o P2002 caía no 400 genérico de
    // sendRouteError com o texto do Prisma no corpo). A transação do store volta inteira.
    try {
      const user = await this.store.createUser(
        {
          ...input,
          name,
          email,
          roles,
          branchIds: uniqueStrings(input.branchIds ?? []),
          status: input.status ?? "active",
          actorUserId: actor?.userId,
        },
        { passwordHash: password.password_hash, passwordAlgorithm: password.password_algorithm },
      );

      return { ...user, temporaryPassword };
    } catch (error) {
      if (error instanceof EmailInGroupError) {
        await this.store.recordCancelledCreation(input.tenantId, email, actor?.userId);
        throw emailInGroup();
      }

      if (isUserEmailUniqueViolation(error)) {
        throw userEmailConflict();
      }

      if (isCpfUniqueViolation(error)) {
        throw userCpfConflict();
      }

      if (isCreationBudgetExhausted(error)) {
        throw creationUnavailable();
      }

      throw error;
    }
  }

  async grantUserAccess(
    input: GrantUserAccessInput,
    actor: AuthenticatedActor,
  ): Promise<GrantedUserAccess> {
    if (input.tenantId !== actor.tenantId) throw accessDeniedAcrossTenants();
    assertRoleAssignmentWithinHierarchy({ actorRoles: actor.roles, currentRoles: [], nextRoles: ["field_technician"] });
    const tenant = await this.store.findTenantById(input.tenantId);
    if (!tenant) throw notFound("tenant_not_found", `Tenant not found: ${input.tenantId}`);
    if (tenant.status !== "active") {
      throw new CoreSaasError(400, "BAD_REQUEST", "inactive_tenant", "Cannot grant access in an inactive tenant.");
    }

    const name = input.name.trim();
    if (!name) {
      throw new CoreSaasError(400, "BAD_REQUEST", "user_name_required", "User name is required.");
    }
    const email = input.email.trim().toLowerCase();
    if (!isEmail(email)) {
      throw new CoreSaasError(400, "BAD_REQUEST", "invalid_user_email", "User email is invalid.");
    }

    try {
      return await this.store.grantAccess({
        tenantId: input.tenantId,
        name,
        email,
        actorUserId: actor.userId,
        ...(input.cpf !== undefined ? { cpf: input.cpf } : {}),
        ...(input.scopes !== undefined ? { scopes: input.scopes } : {}),
      });
    } catch (error) {
      if (error instanceof LoginNotFoundInGroupError) throw loginNotFoundInGroup();
      if (error instanceof LoginAmbiguousInGroupError) throw loginAmbiguousInGroup();
      if (isUserEmailUniqueViolation(error)) throw userEmailConflict();
      if (isCpfUniqueViolation(error)) throw userCpfConflict();
      if (isCreationBudgetExhausted(error)) throw creationUnavailable();
      throw error;
    }
  }

  async updateUser(
    input: UpdateUserInput,
    actor?: UserWriteActor,
  ): Promise<User> {
    assertTenantId(input.tenantId);

    // Tenant-scoped resolution: a user outside the tenant is reported as not_found
    // (404) so we never leak the existence of another tenant's resource.
    const existing = await this.store.findUserByIdForTenant(
      input.userId,
      input.tenantId,
    );

    if (!existing) {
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

    let name: string | undefined;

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

    let roles: Role[] | undefined;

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

    let status: UserStatus | undefined;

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

    if (input.status === "active" && (await this.store.isGrantOutsideGroup(input.tenantId, input.userId))) throw accessOutsideGroup();

    return this.store.updateUser({
      userId: input.userId,
      tenantId: input.tenantId,
      name,
      roles,
      expectedRoles: input.expectedRoles,
      status,
      actor: actor?.authenticatedActor,
      actorUserId: actor?.userId,
      actorRoles: actor?.roles,
    });
  }

  // B-USERS-CONCESSAO-PAINEL (§2.3) — a concessão estreita: o tenant vem do claim (a rota o põe), o papel é constante
  // do servidor; toda a regra (trava, 404, idempotência, 422, 503, uma linha, auditoria) vive no store, numa transação.
  async setOrganizationView(input: SetOrganizationViewInput, actor?: UserWriteActor): Promise<User> {
    assertTenantId(input.tenantId);

    return this.store.setOrganizationView({
      ...input,
      actor: actor?.authenticatedActor,
      actorUserId: actor?.userId,
      actorRoles: actor?.roles,
    });
  }

  async listUsersForTenant(tenantId: string): Promise<User[]> {
    assertTenantId(tenantId);

    return this.store.listUsersByTenant(tenantId);
  }

  async listPendingInvitationUserIds(tenantId: string): Promise<readonly string[]> {
    assertTenantId(tenantId);
    const client = await this.identityPrisma();
    const rows = await withTenantRls(client, tenantId, (tx) => tx.user.findMany({
      where: {
        tenant_id: tenantId,
        status: "active",
        user_invitations: {
          some: {
            used_at: null,
            revoked_at: null,
            expires_at: { gt: new Date() },
          },
        },
        // Como no reenvio, a ausência de credencial ou a senha provisória permite o convite.
        local_auth_credentials: { none: { must_change_password: false } },
      },
      select: { id: true },
    }));
    return rows.map(({ id }) => id);
  }

  async listUsersWithSecondFactor(tenantId: string, userIds: readonly string[]): Promise<readonly string[]> {
    assertTenantId(tenantId);
    if (userIds.length === 0) return [];
    const client = await this.identityPrisma();
    const people = await withTenantRls(client, tenantId, (tx) => tx.user.findMany({
      where: {
        tenant_id: tenantId,
        id: { in: [...userIds] },
        mfa_enrollments: { some: { status: "active", revoked_at: null } },
      },
      select: { id: true },
    }));
    return people.map(({ id }) => id);
  }

  async listExpiredInvitationUserIds(tenantId: string, userIds: readonly string[]): Promise<readonly string[]> {
    assertTenantId(tenantId);
    if (userIds.length === 0) return [];
    // B-USUARIO-CONVITE-EMAIL F5/Q6 (D-DONO-2712-CONVITE-VENCIDO-NA-LISTA) — um único instante para a fronteira:
    // vencido é `expires_at <= agora` (lte inclui o instante da expiração) e nenhum convite utilizável restante
    // (`expires_at > agora`) vale para o MESMO agora. Consulta em lote: só o tenant e só os ids já visíveis.
    const now = new Date();
    const client = await this.identityPrisma();
    const rows = await withTenantRls(client, tenantId, (tx) => tx.user.findMany({
      where: {
        tenant_id: tenantId,
        id: { in: [...userIds] },
        status: "active",
        user_invitations: {
          some: {
            used_at: null,
            revoked_at: null,
            expires_at: { lte: now },
          },
          none: {
            used_at: null,
            revoked_at: null,
            expires_at: { gt: now },
          },
        },
        // Como no pendente e no reenvio, a ausência de credencial ou a senha provisória é "senha ainda não criada".
        local_auth_credentials: { none: { must_change_password: false } },
      },
      select: { id: true },
    }));
    return rows.map(({ id }) => id);
  }

  async listLegacyUserSummariesForTenant(tenantId: string): Promise<LegacyUserSummary[]> {
    assertTenantId(tenantId);
    const client = await this.identityPrisma();
    const rows = await withTenantRls(client, tenantId, (tx) => tx.legacyUserReconciliation.findMany({
      ...legacyUserReconciliationListQuery(tenantId),
      select: {
        id: true,
        user_id: true,
        normalized_email: true,
        status: true,
        reason: true,
        last_activity_at: true,
        next_action: true,
        historical_record: { select: { payload: true } },
      },
    }));

    return rows.map((row) => {
      const payload = row.historical_record.payload;
      const name = isJsonObject(payload) && typeof payload.us_nome === "string"
        ? payload.us_nome
        : null;
      return {
        reference: row.id,
        userId: row.user_id,
        name,
        email: row.normalized_email,
        status: row.status,
        reason: row.reason,
        lastActivityAt: row.last_activity_at,
        nextAction: row.next_action,
      };
    });
  }

  async listLegacyRoleUsage(tenantId: string, visibleUserIds: readonly string[], wholeCompany: boolean): Promise<readonly LegacyRoleUsage[]> {
    assertTenantId(tenantId);
    if (!wholeCompany && visibleUserIds.length === 0) return [];
    const client = await this.identityPrisma();
    const { where } = legacyUserReconciliationListQuery(tenantId);
    const rows = await withTenantRls(client, tenantId, (tx) => tx.legacyUserReconciliation.findMany({
      where: { ...where, ...(wholeCompany ? {} : { user_id: { in: [...visibleUserIds] } }) },
      select: { legacy_profile_key: true, permission_mapping_issue: true, mapped_role_keys: true },
    }));

    const grouped = new Map<string, LegacyRoleUsage>();
    for (const row of rows) {
      const label = row.legacy_profile_key ?? "Perfil não informado";
      const status = row.permission_mapping_issue === "legacy_profile_unmapped" ? "unmatched"
        : row.permission_mapping_issue === null && row.mapped_role_keys.length > 0 ? "mapped" : "pending";
      const roles = [...row.mapped_role_keys].sort();
      const key = JSON.stringify([label, status, roles]);
      grouped.set(key, { label, status, roles, accounts: (grouped.get(key)?.accounts ?? 0) + 1 });
    }
    return [...grouped.values()].sort((first, next) => first.label.localeCompare(next.label, "pt-BR", { numeric: true }));
  }

  async listUsersWithAdjustments(tenantId: string, visibleUserIds: readonly string[], at: Date): Promise<readonly string[]> {
    assertTenantId(tenantId);
    if (visibleUserIds.length === 0) return [];
    const client = await this.identityPrisma();
    return withTenantRls(client, tenantId, (tx) =>
      new UserPermissionGrantRepository(tx).listUsersWithAdjustments(tenantId, visibleUserIds, at));
  }

  async getUserForTenant(userId: string, tenantId: string): Promise<User> {
    assertTenantId(tenantId);

    const user = await this.store.findUserByIdForTenant(userId, tenantId);

    if (!user) {
      throw notFound("user_not_found", `User not found: ${userId}`);
    }

    return user;
  }

  async listUserPermissionGrants(userId: string, tenantId: string): Promise<UserPermissionGrant[]> {
    assertTenantId(tenantId);
    await this.getUserForTenant(userId, tenantId);
    const client = await this.identityPrisma();
    return withTenantRls(client, tenantId, async (tx) => {
      const rows = await new UserPermissionGrantRepository(tx).listByUserForTenant(userId, tenantId);
      return rows.map(mapPermissionGrant);
    });
  }

  // B-DEVADMUNICO-2412 (item 5) — a conferência de alcance de quem dá/tira liberação avulsa vale DENTRO da
  // transação, sob a trava da linha da pessoa: o mesmo mutex e a mesma conta do `updateUser`. O alvo que sai do
  // alcance de quem age entre a conferência da rota e a gravação responde como o inexistente (404) antes de
  // qualquer 403/409, e nada é gravado.
  private async assertManagesGrantTargetInTx(
    tx: Prisma.TransactionClient,
    actor: AuthenticatedActor,
    targetUserId: string,
  ): Promise<void> {
    await tx.$queryRaw`SELECT id FROM users WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${targetUserId}::uuid FOR NO KEY UPDATE`;
    const reach = await readWriterAndTargetReach(tx, {
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      targetUserId,
    });
    assertWriterSeesTarget(reach, targetUserId); // USR-PATIO:liberacoes-404-antes
    // A mesma regra da rota: quem é restrito não dá nem tira liberação de si mesmo, mesmo restringido no meio do pedido.
    if (!writerManagesTarget(reach)) throw targetNotManageableError(); // USR-PATIO:liberacoes-alcance-na-tx
  }

  private async individualGrantWriter(tx: Prisma.TransactionClient, actor: UserWriteActor, userId: string) {
    // Ordem única de travas para o autor e a pessoa; releitura dentro da mesma transação da escrita.
    await tx.$queryRaw`SELECT id FROM users WHERE tenant_id = ${actor.tenantId}::uuid AND id IN (${actor.userId}::uuid, ${userId}::uuid) ORDER BY id FOR NO KEY UPDATE`;
    const result = await createPersistentAuthorizationResolver({ transaction: tx })({ tenantId: actor.tenantId, userId: actor.userId });
    const current = { ...actor, roles: result.roles, permissions: result.permissions, deniedPermissions: result.deniedPermissions, explicitPermissions: true };
    const groupManager = result.roles.includes("tenant_admin") && await isLiveGroupManager(tx, actor);
    assertIndividualGrantActor(current, userId, groupManager);
    return { actor: current, groupManager };
  }

  async upsertUserPermissionGrant(
    input: UpsertUserPermissionGrantInput,
    actor: UserWriteActor,
  ): Promise<UserPermissionGrant> {
    const normalized = validatePermissionGrantInput(input);
    if (actor.tenantId !== normalized.tenantId) throw notFound("user_not_found", "User not found.");
    const client = await this.identityPrisma();

    return withTenantRls(client, normalized.tenantId, async (tx) => {
      const authority = await this.individualGrantWriter(tx, actor, normalized.userId);
      const accessPolicy = buildIndividualGrantPolicy(normalized, authority.actor, authority.groupManager);
      const permission = await tx.permission.findUnique({ where: { key: normalized.permission } });
      if (!permission) throw new CoreSaasError(400, "BAD_REQUEST", "unknown_permission", "Unknown permission.");
      if (!authority.groupManager) await this.assertManagesGrantTargetInTx(tx, authority.actor, normalized.userId);
      const writer = {
        tenantId: normalized.tenantId,
        actor: actor.authenticatedActor,
        actorUserId: actor.userId,
        actorRoles: actor.roles,
        targetUserId: normalized.userId,
      };
      await assertNotLiveGroupManager(tx, writer);
      const repository = new UserPermissionGrantRepository(tx);
      const before = await tx.userPermissionGrant.findUnique({
        where: {
          tenant_id_user_id_permission_id_effect: {
            tenant_id: normalized.tenantId,
            user_id: normalized.userId,
            permission_id: permission.id,
            effect: normalized.effect,
          },
        },
        include: { permission: true },
      });
      if (before && (before.effect === "deny" || readScreenGrantPolicy(before.access_policy)?.deny.length)) {
        const previous = mapPermissionGrant(before);
        const next = { ...previous, accessPolicy, startsAt: normalized.startsAt, expiresAt: normalized.expiresAt, revokedAt: null };
        const profile = authority.groupManager ? null : await createPersistentAuthorizationResolver({ transaction: tx }, { ignoreIndividualGrants: true, includeTargetState: true })({ tenantId: normalized.tenantId, userId: normalized.userId });
        const grants = authority.groupManager ? [] : await repository.listByUserForTenant(normalized.userId, normalized.tenantId);
        const unmasked = grantUpdateRestoredPermissions(previous, next, profile?.targetState === "active" ? profile.permissions : null, grants.map(mapPermissionGrant));
        for (const key of unmasked) assertIndividualPermissionHeld(authority.actor, key, authority.groupManager);
      }
      let row;
      try {
        row = await repository.upsert({
          tenant_id: normalized.tenantId,
          user_id: normalized.userId,
          permission_id: permission.id,
          effect: normalized.effect,
          starts_at: normalized.startsAt,
          expires_at: normalized.expiresAt,
          reason: normalized.reason,
          access_policy: accessPolicy,
          actor_user_id: actor.userId,
        });
      } catch (error) {
        if (error instanceof Error && error.message === "User does not belong to tenant.") {
          throw notFound("user_not_found", "User not found.");
        }
        throw error;
      }
      const revokedSessions = await tx.authSession.updateMany({
        where: {
          tenant_id: normalized.tenantId,
          user_id: normalized.userId,
          revoked_at: null,
        },
        data: { revoked_at: new Date() },
      });
      await tx.auditLog.create({
        data: {
          tenant_id: normalized.tenantId,
          actor_user_id: actor.userId,
          action: "user_permission_grant.upserted",
          entity: "user_permission_grant",
          entity_id: row.id,
          metadata: {
            userId: normalized.userId,
            before: before ? permissionGrantAuditSnapshot(before) : null,
            after: permissionGrantAuditSnapshot(row),
            revoked_sessions: revokedSessions.count,
          },
        },
      });
      return mapPermissionGrant(row);
    });
  }

  async revokeUserPermissionGrant(
    grantId: string,
    tenantId: string,
    actor: UserWriteActor,
    reason?: string,
    userId?: string,
  ): Promise<void> {
    assertTenantId(tenantId);
    if (actor.tenantId !== tenantId) throw notFound("grant_not_found", "Grant not found.");
    const client = await this.identityPrisma();
    await withTenantRls(client, tenantId, async (tx) => {
      if (userId === undefined) throw notFound("grant_not_found", "Grant not found.");
      const authority = await this.individualGrantWriter(tx, actor, userId);
      const before = await tx.userPermissionGrant.findFirst({
        where: { id: grantId, tenant_id: tenantId, revoked_at: null },
        include: { permission: true },
      });
      // B-USUARIOS-POR-PATIO — a liberação tem de ser da pessoa do pedido; sem `userId` não há como conferir
      // a titularidade, e de outra pessoa responde como a inexistente (fail-closed).
      if (userId === undefined || before?.user_id !== userId) throw notFound("grant_not_found", "Grant not found."); // USR-PATIO:liberacao-da-pessoa-servico
      if (!authority.groupManager) await this.assertManagesGrantTargetInTx(tx, authority.actor, before.user_id);
      if (before.effect === "deny") {
        assertIndividualPermissionHeld(authority.actor, before.permission.key, authority.groupManager);
      }
      const policy = readScreenGrantPolicy(before.access_policy);
      if (policy?.deny.length && !authority.groupManager) {
        const profile = await createPersistentAuthorizationResolver({ transaction: tx }, { ignoreIndividualGrants: true, includeTargetState: true })({ tenantId, userId });
        const grants = await new UserPermissionGrantRepository(tx).listByUserForTenant(userId, tenantId);
        const restored = restoredGrantPermissions(mapPermissionGrant(before), profile.targetState === "active" ? profile.permissions : null, grants.map(mapPermissionGrant));
        for (const key of restored) assertIndividualPermissionHeld(authority.actor, key, false);
      }
      const writer = {
        tenantId: tenantId,
        actor: actor.authenticatedActor,
        actorUserId: actor.userId,
        actorRoles: actor.roles,
        targetUserId: before.user_id,
      };
      await assertNotLiveGroupManager(tx, writer);
      const result = await new UserPermissionGrantRepository(tx).revoke(
        grantId,
        tenantId,
        actor.userId,
        new Date(),
      );
      if (result.count === 0 || !before) throw notFound("grant_not_found", "Grant not found.");
      const revokedSessions = await tx.authSession.updateMany({
        where: {
          tenant_id: tenantId,
          user_id: before.user_id,
          revoked_at: null,
        },
        data: { revoked_at: new Date() },
      });
      await tx.auditLog.create({
        data: {
          tenant_id: tenantId,
          actor_user_id: actor.userId,
          action: "user_permission_grant.revoked",
          entity: "user_permission_grant",
          entity_id: grantId,
          metadata: {
            before: permissionGrantAuditSnapshot(before),
            after: { ...permissionGrantAuditSnapshot(before), revoked: true },
            // CA-03 (M-03): o motivo do restore é gravado no evento de auditoria (allowlist: string ou null).
            restoreReason: reason ?? null,
            revoked_sessions: revokedSessions.count,
          },
        },
      });
    });
  }

  async listRoles(): Promise<RoleDefinition[]> {
    return listRoleDefinitions();
  }

  async getRoleDefinition(role: string): Promise<RoleDefinition> {
    const normalizedRole = this.validateRole(role);

    return {
      role: normalizedRole,
      permissions: [...getRolePermissions(normalizedRole)],
    };
  }

  isValidRole(role: string): boolean {
    return isValidRole(role);
  }

  // B-O6R-01 (Ω6R-SEC-001, "500→400 de carona") — papel fora do catálogo era Error cru; vira
  // CoreSaasError 400 invalid_role. A allowlist de atribuição NÃO vive aqui: este método também
  // serve getRoleDefinition (leitura de papel de plataforma é legítima). Quem barra a ATRIBUIÇÃO
  // é assertAssignableRole nos caminhos de create/update (abaixo).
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

  // B-O6R-01 (Ω6R-SEC-001) — ponto de validação do UPDATE (prisma): mesma allowlist do create.
  // Papel de plataforma → 403 role_not_assignable (o vetor real do achado era o PATCH self).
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

  // B-O6R-01 (Ω6R-TEN-001) — `listTenantsForUserEmail` foi REMOVIDA (correlacionava contas pelo
  // e-mail e emitia acesso sem prova de vínculo). Os quatro consumidores migraram para os
  // métodos de identidade abaixo. A leitura pré-autenticação atravessa a função elevada
  // `auth_login_candidates` (a única entrada cross-tenant por e-mail — §6.3 do plano).

  async listLoginCandidates(email: string): Promise<LoginCandidate[]> {
    const [{ prisma }, { listLoginCandidatesViaFunction }] = await Promise.all([
      import("../../../database/prisma.js"),
      import("../../auth/repositories/login-candidates.repository.js"),
    ]);
    const rows = await listLoginCandidatesViaFunction(prisma, email);

    const candidates: LoginCandidate[] = [];
    for (const row of rows) {
      if (await this.grantEnded(prisma, row.tenant_id, row.user_id)) continue;
      candidates.push({ tenantId: row.tenant_id, userId: row.user_id });
    }
    return candidates;
  }

  // B-APP-ORG-2S-c (SC) — o candidato do Entrar: filtra o par `concessao` cuja origem saiu do grupo.
  private async grantEnded(prisma: PrismaClient, tenantId: string, userId: string): Promise<boolean> {
    return grantEndedOutsideGroup(prisma, tenantId, userId);
  }
  async listTenantsForIdentity(actor: AuthJwtActor): Promise<TenantMembership[]> {
    const [{ prisma }, { setIdentityRlsContext, setTenantRlsContext }, { normalizePairIdentity }] =
      await Promise.all([
        import("../../../database/prisma.js"),
        import("../../../database/rls.js"),
        import("../../auth/services/identity-resolver.js"),
      ]);

    // UMA ÚNICA transação (§3.6): o braço de identidade lê os próprios vínculos e o GUC de
    // tenant é TROCADO DENTRO da mesma transação para reler status por organização. Nunca
    // withTenantRls aninhado (não há transação aninhada em Prisma).
    return prisma.$transaction(async (tx) => {
      let identityId = await setIdentityRlsContext(tx, actor);

      if (!identityId) {
        // §3.4 — normalização preguiçosa do par do token (escrita em caminho de leitura,
        // declarado: não roda em réplica de leitura; hoje não há réplica).
        await normalizePairIdentity(tx, actor.tenantId, actor.userId);
        identityId = await setIdentityRlsContext(tx, actor);
      }

      if (!identityId) {
        return [];
      }

      const links = await new IdentityLinkRepository(tx).listByIdentity(identityId);
      const memberships: TenantMembership[] = [];

      for (const link of links) {
        await setTenantRlsContext(tx, link.tenant_id);

        // Replica os dois filtros do consumidor antigo (status de usuário e de organização) —
        // provados por testes em tests/auth-identity-links-db.test.ts (§7, grupo TEN-001).
        const user = await tx.user.findFirst({
          where: {
            id: link.user_id,
            tenant_id: link.tenant_id,
            status: "active",
          },
          include: {
            role_assignments: { include: { role: true } },
          },
        });

        if (!user) {
          continue;
        }

        // `tenants` não tem RLS (nenhum ENABLE ROW LEVEL SECURITY de tenants em migração).
        const tenant = await tx.tenant.findFirst({ where: { id: link.tenant_id } });

        if (!tenant || tenant.status !== "active") {
          continue;
        }

        memberships.push({
          tenant: mapTenantFromPrisma(tenant),
          user: mapUserFromPrisma(user as Parameters<typeof mapUserFromPrisma>[0]),
        });
      }

      return memberships;
    });
  }

  async findMembershipForIdentity(
    actor: AuthJwtActor,
    requestedTenantId: string,
  ): Promise<TenantMembership | null> {
    const [prisma, { setTenantRlsContext }, { resolveIdentityIdForPair, normalizePairIdentity }] =
      await Promise.all([
        this.identityPrisma(),
        import("../../../database/rls.js"),
        import("../../auth/services/identity-resolver.js"),
      ]);

    // §6.5 — SEM GUC de identidade (S2): resolve a identidade do ator por (tenant ativo, sub)
    // sob o braço de tenant, depois lê o vínculo da organização pedida sob o braço de tenant DA
    // ORGANIZAÇÃO PEDIDA, filtrando pela identidade em VARIÁVEL. O identity_id nunca sai do
    // processo (varredura por valor cobre esta rota — §5.7).
    return prisma.$transaction(async (tx) => {
      await setTenantRlsContext(tx, actor.tenantId);

      // B-USERS-ACESSO-SEG (P-SEG-2, Emenda 1) — com a senha provisória ainda não trocada, a sessão
      // não troca de organização. Lido sob o GUC da organização ATIVA do ator, antes de olhar a
      // organização pedida: a recusa não lê nem devolve nada dela.
      const marks = await tx.$queryRaw<Array<{ must_change_password: boolean }>>`
        SELECT must_change_password FROM local_auth_credentials
        WHERE tenant_id = ${actor.tenantId}::uuid AND user_id = ${actor.userId}::uuid
      `;

      if (marks.some((mark) => mark.must_change_password)) {
        throw passwordChangeRequired();
      }

      let identityId = await resolveIdentityIdForPair(tx, actor.tenantId, actor.userId);

      if (!identityId) {
        // C8 — normaliza SOMENTE o par do token corrente; jamais o usuário da organização pedida.
        identityId = await normalizePairIdentity(tx, actor.tenantId, actor.userId);
      }

      if (!identityId) {
        return null;
      }

      await setTenantRlsContext(tx, requestedTenantId);

      const link = await new IdentityLinkRepository(tx).findByIdentityAndTenant(
        identityId,
        requestedTenantId,
      );

      if (!link) {
        return null;
      }

      const user = await tx.user.findFirst({
        where: {
          id: link.user_id,
          tenant_id: link.tenant_id,
          status: "active",
        },
        include: {
          role_assignments: { include: { role: true } },
          local_auth_credentials: { select: { must_change_password: true } },
        },
      });

      if (!user) {
        return null;
      }

      if (await grantEndedByGroupExit(tx, { tenantId: requestedTenantId, userId: user.id })) return null;

      const tenant = await tx.tenant.findFirst({ where: { id: link.tenant_id } });

      if (!tenant || tenant.status !== "active") {
        return null;
      }

      // B-USERS-ACESSO-SEG (P-SESSAO-RESTRITA) — a marca do par de DESTINO, lida sob o GUC de
      // destino junto do usuário: o token da organização pedida nasce restrito se ela estiver
      // ligada. Par sem linha de credencial conta como NÃO marcado (RQ-3).
      const { local_auth_credentials: linhas, ...userRow } = user;

      return {
        tenant: mapTenantFromPrisma(tenant),
        user: mapUserFromPrisma(userRow as Parameters<typeof mapUserFromPrisma>[0]),
        mustChangePassword: linhas.some((linha) => linha.must_change_password === true),
      };
    });
  }

  async resolveIdentityForUser(actor: {
    readonly tenantId: string;
    readonly userId: string;
  }): Promise<string | null> {
    const [prisma, { withTenantRls }, { normalizePairIdentity }] = await Promise.all([
      this.identityPrisma(),
      import("../../../database/rls.js"),
      import("../../auth/services/identity-resolver.js"),
    ]);

    return withTenantRls(prisma, actor.tenantId, (tx) =>
      normalizePairIdentity(tx, actor.tenantId, actor.userId),
    );
  }

  async getAuditEventsForTenant(tenantId: string): Promise<AuditEvent[]> {
    assertTenantId(tenantId);

    return this.store.listAuditEventsByTenant(tenantId);
  }

  async listFinancialAuditActorIds(tenantId: string, filters: FinancialAuditFilters): Promise<readonly string[]> {
    assertTenantId(tenantId);
    if (!validFinancialAuditActor(filters.actorId)) return [];
    const prisma = await this.identityPrisma();
    return withTenantRls(prisma, tenantId, async (tx) => {
      const actors = await tx.auditLog.groupBy({
        by: ["actor_user_id"],
        where: financialAuditWhere(tenantId, filters),
      });
      return actors.map((actor) => actor.actor_user_id ?? "system");
    });
  }

  async getFinancialAuditEvents(tenantId: string, query: FinancialAuditQuery): Promise<FinancialAuditPage> {
    assertTenantId(tenantId);
    if (!validFinancialAuditActor(query.actorId) || query.visibleActorIds.length === 0) {
      return { events: [], total: 0 };
    }
    const prisma = await this.identityPrisma();
    const where: Prisma.AuditLogWhereInput = {
      ...financialAuditWhere(tenantId, query),
      OR: [
        { actor_user_id: { in: query.visibleActorIds.filter((id) => id !== "system") } },
        ...(query.visibleActorIds.includes("system") ? [{ actor_user_id: null }] : []),
      ],
    };
    return withTenantRls(prisma, tenantId, async (tx) => {
      const [total, rows] = await Promise.all([
        tx.auditLog.count({ where }),
        tx.auditLog.findMany({ where, orderBy: [{ created_at: "desc" }, { id: "desc" }], skip: query.offset, take: query.limit,
          select: { id: true, action: true, actor_user_id: true, created_at: true, actor_user: { select: { name: true, tenant_id: true } } } }),
      ]);
      return { total, events: rows.map((row) => {
        const actorId = row.actor_user_id ?? "system";
        return { id: row.id, action: row.action, actor_user_id: actorId, tenant_id: tenantId, timestamp: row.created_at,
          actorLabel: financialAuditActorLabel(actorId, row.actor_user?.tenant_id === tenantId ? row.actor_user.name : undefined) };
      }) };
    });
  }

  async recordAudit(input: Omit<AuditEvent, "id" | "timestamp">): Promise<AuditEvent> {
    assertTenantId(input.tenant_id);

    return this.store.saveAuditEvent(input);
  }
}

function validFinancialAuditActor(actorId?: string): boolean {
  return !actorId || actorId === "system" ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(actorId);
}

function financialAuditWhere(tenantId: string, filters: FinancialAuditFilters): Prisma.AuditLogWhereInput {
  return {
    tenant_id: tenantId,
    ...(filters.action ? { action: filters.action } : {}),
    ...(filters.actorId ? { actor_user_id: filters.actorId === "system" ? null : filters.actorId } : {}),
    ...(filters.from || filters.to ? { created_at: { gte: filters.from, lte: filters.to } } : {}),
    AND: [{
      OR: [
        { action: { in: [...FINANCIAL_ADJUSTMENT_ACTIONS] } },
        { action: "financial_title.status_changed", metadata: { path: ["status"], equals: "cancelled" } },
      ],
    }],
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

// B-USERS-ACESSO-SEG (P-SEG-2) — a sessão da senha provisória só troca a senha. Código e motivo fixos,
// os mesmos da religação (identity-link.service.ts).
export function passwordChangeRequired(): CoreSaasError {
  return new CoreSaasError(
    403,
    "FORBIDDEN",
    "password_change_required",
    "Password change is required before this action.",
  );
}

// B-APP-ORG-2S (S1) — a trava do e-mail unico no grupo: recusa fixa, sem revelar o outro patio.
export function emailInGroup(): CoreSaasError {
  return new CoreSaasError(
    409,
    "CONFLICT",
    "email_in_group",
    "Este e-mail já tem acesso no grupo.",
  );
}

export function loginNotFoundInGroup(): CoreSaasError {
  return new CoreSaasError(
    404,
    "NOT_FOUND",
    "login_not_found_in_group",
    "Não há login com este e-mail no grupo.",
  );
}

export function loginAmbiguousInGroup(): CoreSaasError {
  return new CoreSaasError(
    409,
    "CONFLICT",
    "login_ambiguous_in_group",
    "Há mais de um login com este e-mail no grupo. Fale com o gestor do grupo.",
  );
}

// B-APP-ORG-2S-c (SC, X6) — reativar um par `concessao` cuja origem saiu do grupo: 409 fixo.
export function accessOutsideGroup(): CoreSaasError {
  return new CoreSaasError(
    409,
    "CONFLICT",
    "access_outside_group",
    "Este acesso pertence a um pátio que saiu do grupo.",
  );
}
// B-APP-ORG-2S (S1, K14) — a criacao que esperou alem do prazo da transacao: 503 fixo, nada criado.
export function creationUnavailable(): CoreSaasError {
  return new CoreSaasError(
    503,
    "SERVICE_UNAVAILABLE",
    "creation_unavailable",
    "A criação não pôde ser concluída. Nada foi criado; tente de novo.",
  );
}

// O orcamento da criacao estourou (lock/statement timeout locais, transacao ou conexao): o driver
// entrega o cancelamento como erro bruto; a rota responde 503 fixo, sem mensagem crua.
function isCreationBudgetExhausted(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const candidate = error as {
    readonly code?: unknown;
    readonly cause?: { readonly code?: unknown };
    readonly meta?: { readonly code?: unknown; readonly message?: unknown };
    readonly message?: unknown;
  };

  if (candidate.code === "P2028") {
    return true;
  }

  const databaseCode = candidate.cause?.code ?? candidate.meta?.code;
  if (databaseCode === "55P03" || databaseCode === "57014") {
    return true;
  }

  return typeof candidate.message === "string" && /lock timeout|statement timeout|canceling statement/i.test(candidate.message);
}

// B-USERS-ACESSO-SEG (S6) — o mesmo código e o mesmo motivo do caminho de memória.
export function userEmailConflict(): CoreSaasError {
  return new CoreSaasError(
    409,
    "CONFLICT",
    "user_email_conflict",
    "A user with this email already exists in this organization.",
  );
}

// B-CADASTROS-COMPLETOS F11a — CPF de outra pessoa da organização (índice único); a recusa não devolve o CPF.
export function userCpfConflict(): CoreSaasError {
  return new CoreSaasError(409, "CONFLICT", "cpf_already_used", "Este CPF já está cadastrado para outra pessoa da organização.");
}

// P2002 do índice único (tenant_id, email) de `users`. Medido no Postgres 16 do bloco, com o
// adaptador de driver (PrismaPg): sob o SUPERUSUÁRIO o meta traz
// driverAdapterError.cause.constraint.fields = ["tenant_id","email"]; sob o papel de runtime
// (NOSUPERUSER NOBYPASSRLS) NÃO traz — com RLS ligado o Postgres omite o DETAIL com a chave, e o
// adaptador fica só com a mensagem original, que nomeia o índice. Por isso a leitura aceita os dois:
// os campos quando existem, o nome do índice quando não. Um teste só com superusuário veria só o
// primeiro caso e passaria com o código que falha em produção.
const USERS_EMAIL_UNIQUE_INDEX = "users_tenant_id_email_key";

function isUserEmailUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const candidate = error as {
    readonly code?: unknown;
    readonly meta?: {
      readonly modelName?: unknown;
      readonly target?: unknown;
      readonly driverAdapterError?: {
        readonly cause?: {
          readonly originalMessage?: unknown;
          readonly constraint?: { readonly fields?: unknown };
        };
      };
    };
  };

  if (candidate.code !== "P2002" || candidate.meta?.modelName !== "User") {
    return false;
  }

  const cause = candidate.meta.driverAdapterError?.cause;
  const fields = cause?.constraint?.fields ?? candidate.meta.target;

  if (Array.isArray(fields)) {
    return fields.includes("email");
  }

  return typeof cause?.originalMessage === "string" && cause.originalMessage.includes(USERS_EMAIL_UNIQUE_INDEX);
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

type PermissionGrantRow = {
  readonly id: string;
  readonly user_id: string;
  readonly effect: string;
  readonly starts_at: Date;
  readonly expires_at: Date | null;
  readonly revoked_at: Date | null;
  readonly reason: string;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly permission: { readonly key: string };
  readonly access_policy?: unknown;
};

function mapPermissionGrant(row: PermissionGrantRow): UserPermissionGrant {
  if (!isValidPermission(row.permission.key) || (row.effect !== "allow" && row.effect !== "deny")) {
    throw new Error("Invalid persisted user permission grant.");
  }
  return {
    id: row.id,
    userId: row.user_id,
    permission: row.permission.key,
    accessPolicy: readScreenGrantPolicy(row.access_policy),
    effect: row.effect,
    startsAt: row.starts_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    reason: row.reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function permissionGrantAuditSnapshot(row: PermissionGrantRow) {
  return {
    userId: row.user_id,
    permission: row.permission.key,
    accessPolicy: readScreenGrantPolicy(row.access_policy),
    effect: row.effect,
    startsAt: row.starts_at.toISOString(),
    expiresAt: row.expires_at?.toISOString() ?? null,
    revoked: row.revoked_at !== null,
    reason: row.reason,
  };
}

function validatePermissionGrantInput(input: UpsertUserPermissionGrantInput): Omit<
  UpsertUserPermissionGrantInput, "startsAt" | "expiresAt"
> & { readonly startsAt: Date; readonly expiresAt: Date | null } {
  assertTenantId(input.tenantId);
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
  if (Number.isNaN(startsAt.getTime()) || (expiresAt && Number.isNaN(expiresAt.getTime()))) {
    throw new CoreSaasError(400, "BAD_REQUEST", "invalid_grant_validity", "Invalid grant validity.");
  }
  if (expiresAt && expiresAt <= startsAt) {
    throw new CoreSaasError(400, "BAD_REQUEST", "invalid_grant_validity", "Expiration must follow start.");
  }
  return { ...input, permission, reason, startsAt, expiresAt };
}

function uniqueRoles(values: readonly Role[]): Role[] {
  return [...new Set(values)];
}

function isEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
