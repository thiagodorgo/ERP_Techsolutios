import { Router } from "express";

import {
  canGrantUserAccessScopes,
  canManageUserTarget,
  canReadUserTarget,
} from "../access-scope/user-access-scope.js";
import { resolveUserTargetReach } from "../access-scope/user-target-reach.js";
import {
  sendCreationInvitation,
  withCreationInvitation,
} from "../../auth/services/creation-invitation.js";
import { requirePermission, requireRole, requireTenantContext } from "../middleware/rbac.middleware.js";
import type { ICoreSaasService } from "../services/core-saas-service.interface.js";
import {
  createDefaultUserAccessScopeStore,
  parseUserAccessScopesPayload,
  toUserAccessScopeEntry,
} from "../services/user-access-scope.service.js";
import { CoreSaasError, type AuthenticatedActor, type UpdateUserInput, type UserStatus } from "../types/core-saas.types.js";
import {
  handleAsyncRoute,
  readRouteParam,
  readString,
  readStringArray,
} from "./http.js";

export function createUsersRouter(service: ICoreSaasService): Router {
  const router = Router();

  // B-LEG-M09-02 / B-GRAVE-M02-404-ENTRE-ORGS — resolução do usuário-alvo com 404 UNIFORME
  // (inexistente ≡ outro tenant). A primitiva `getUserForTenant` passa a responder 404 uniforme nos
  // DOIS modos (memória e Prisma); o colapso local abaixo continua de pé como DEFESA EM PROFUNDIDADE,
  // não como correção de um 403 cross-tenant que a primitiva não emite mais.
  const userNotFound = (): CoreSaasError =>
    new CoreSaasError(404, "NOT_FOUND", "user_not_found", "User was not found for this organization.");
  const requireUserInTenant = async (coreService: ICoreSaasService, userId: string, tenantId: string): Promise<void> => {
    try {
      await coreService.getUserForTenant(userId, tenantId);
    } catch {
      throw userNotFound();
    }
  };

  // B-USERS-CONCESSAO-PAINEL — a mesma régua de alcance do PUT de `access-scope`: pessoa fora do alcance é 404 uniforme;
  // visível e maior que quem age é 403; e quem não vê a empresa inteira não dá a visão da empresa inteira a ninguém.
  const changeOrganizationView = async (actor: AuthenticatedActor & { readonly tenantId: string }, userId: string, granted: boolean) => {
    await requireUserInTenant(service, userId, actor.tenantId);
    const reach = await resolveUserTargetReach({ tenantId: actor.tenantId, actorUserId: actor.userId, targetUserId: userId });
    if (!canReadUserTarget(reach.actorScope, reach.targetScope, reach.sameUser)) throw userNotFound(); // B-USERS-CONCESSAO:alcance-le
    if (granted && !canGrantUserAccessScopes(reach.actorScope, [{ scopeType: "ORGANIZATION", resourceId: null }])) {
      throw new CoreSaasError(403, "FORBIDDEN", "scope_not_grantable", "Só quem vê a empresa inteira pode dar a Visão da organização."); // B-USERS-CONCESSAO:alcance-da
    }
    if (!canManageUserTarget(reach.actorScope, reach.targetScope, reach.sameUser)) {
      throw new CoreSaasError(403, "FORBIDDEN", "target_not_manageable", "Esta pessoa está fora do seu alcance."); // B-USERS-CONCESSAO:alcance-gere
    }
    return service.setOrganizationView({ userId, tenantId: actor.tenantId, granted }, actor);
  };

  router.get(
    "/",
    requirePermission("users.read"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const users = await service.listUsersForTenant(actor.tenantId);
      const canReadLegacyArchive = actor.permissions.includes("legacy_archive:read_people");
      const legacyAccounts = canReadLegacyArchive
        ? await service.listLegacyUserSummariesForTenant(actor.tenantId)
        : undefined;
      const publicLegacyAccounts = legacyAccounts?.map((account) => ({
        reference: account.reference,
        userId: account.userId,
        name: account.name,
        email: account.email,
        status: account.status,
        reason: account.reason,
        lastActivityAt: account.lastActivityAt,
        nextAction: account.nextAction,
      }));

      response.status(200).json({
        data: users,
        ...(publicLegacyAccounts ? { legacyAccounts: publicLegacyAccounts } : {}),
      });
    }),
  );

  router.post(
    "/",
    requirePermission("users.manage"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const body = request.body as Record<string, unknown>;
      const user = await service.createUser(
        {
          tenantId: actor.tenantId,
          name: readString(body.name),
          email: readString(body.email),
          roles: readStringArray(body.roles),
          branchIds: readStringArray(body.branchIds),
          status: body.status === "inactive" ? "inactive" : undefined,
        },
        actor,
      );

      const invitation =
        user.temporaryPassword === undefined
          ? null
          : await sendCreationInvitation({
              tenantId: actor.tenantId,
              userId: user.id,
              actorUserId: actor.userId,
              active: user.status === "active",
            });

      response.status(201).json({
        data: invitation === null ? user : withCreationInvitation(user, invitation),
      });
    }),
  );

  router.post(
    "/access-grants",
    requirePermission("users.manage"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const body = request.body as Record<string, unknown>;
      const result = await service.grantUserAccess(
        {
          tenantId: actor.tenantId,
          name: readString(body.name),
          email: readString(body.email),
        },
        actor,
      );

      response.status(201).json({ data: { user: result.user } });
    }),
  );

  router.patch(
    "/:userId",
    requirePermission("users.manage"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const body = request.body as Record<string, unknown>;

      const input: UpdateUserInput = {
        userId: readRouteParam(request.params.userId),
        // Tenant comes from the authenticated claim; any tenant in the body is ignored.
        tenantId: actor.tenantId,
        ...(typeof body.name === "string" ? { name: readString(body.name) } : {}),
        ...("roles" in body ? { roles: readStringArray(body.roles) } : {}),
        ...("status" in body ? { status: body.status as UserStatus } : {}),
      };

      const user = await service.updateUser(input, actor);

      response.status(200).json({
        data: user,
      });
    }),
  );

  // B-USERS-CONCESSAO-PAINEL — conceder / retirar SÓ a "Visão da organização". O corpo é IGNORADO por inteiro (nenhum papel,
  // nome ou status vem dele); o tenant vem do claim. Quem chama precisa de `users:grant_organization_view`, não de `users.manage`.
  router.put(
    "/:userId/organization-view",
    requirePermission("users:grant_organization_view"), // B-USERS-CONCESSAO:put-gate
    handleAsyncRoute(async (request, response) => {
      const user = await changeOrganizationView(requireTenantContext(request), readRouteParam(request.params.userId), true); // B-USERS-CONCESSAO:put
      response.status(200).json({ data: user });
    }),
  );
  router.delete(
    "/:userId/organization-view",
    requirePermission("users:grant_organization_view"), // B-USERS-CONCESSAO:delete-gate
    handleAsyncRoute(async (request, response) => {
      const user = await changeOrganizationView(requireTenantContext(request), readRouteParam(request.params.userId), false); // B-USERS-CONCESSAO:delete
      response.status(200).json({ data: user });
    }),
  );

  router.get(
    "/:userId/permission-grants",
    requireRole("tenant_admin"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      response.status(200).json({
        data: await service.listUserPermissionGrants(
          readRouteParam(request.params.userId),
          actor.tenantId,
        ),
      });
    }),
  );

  router.post(
    "/:userId/permission-grants",
    requireRole("tenant_admin"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const body = request.body as Record<string, unknown>;
      const startsAt = typeof body.startsAt === "string" ? new Date(body.startsAt) : undefined;
      const expiresAt = typeof body.expiresAt === "string" ? new Date(body.expiresAt) : null;
      const effect = readString(body.effect);
      if (effect !== "allow" && effect !== "deny") {
        throw new CoreSaasError(
          400,
          "BAD_REQUEST",
          "invalid_grant_effect",
          "Permission grant effect must be allow or deny.",
        );
      }
      const grant = await service.upsertUserPermissionGrant(
        {
          tenantId: actor.tenantId,
          userId: readRouteParam(request.params.userId),
          permission: readString(body.permission),
          effect,
          startsAt,
          expiresAt,
          reason: readString(body.reason),
        },
        actor,
      );
      response.status(200).json({ data: grant });
    }),
  );

  router.delete(
    "/:userId/permission-grants/:grantId",
    requireRole("tenant_admin"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      // CA-03 (M-03): o DELETE/restore exige motivo não branco no contrato da rota, igual ao upsert.
      const body = (request.body ?? {}) as Record<string, unknown>;
      const reason = readString(body.reason).trim();
      if (!reason) {
        throw new CoreSaasError(400, "BAD_REQUEST", "grant_reason_required", "Reason is required.");
      }
      // Resolve o usuário no mesmo tenant antes de revogar: id de outro tenant nunca vira oráculo.
      await service.getUserForTenant(readRouteParam(request.params.userId), actor.tenantId);
      // A interface `ICoreSaasService` (fora do PERMITIDO) mantém 3 argumentos; o Prisma aceita um
      // 4º opcional para gravar o motivo na auditoria do restore (CA-03). Cast estreito só para isso.
      await (
        service as unknown as {
          revokeUserPermissionGrant(
            grantId: string,
            tenantId: string,
            actor: AuthenticatedActor,
            reason: string,
          ): Promise<void>;
        }
      ).revokeUserPermissionGrant(
        readRouteParam(request.params.grantId),
        actor.tenantId,
        actor,
        reason,
      );
      response.status(204).send();
    }),
  );

  // B-LEG-M09-02 (T-018) — configuração do escopo de acesso do usuário (linha-por-tipo em
  // user_access_scopes). `users.manage` (não requireRole): superfície de administração do tenant —
  // E4(d) da Emenda 1. O usuário é resolvido no tenant do ator ANTES (id de outro tenant → 404, nunca oráculo);
  // o tenant vem SEMPRE do claim (corpo é ignorado). PUT SUBSTITUI o conjunto inteiro.
  router.get(
    "/:userId/access-scope",
    requirePermission("users.manage"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const userId = readRouteParam(request.params.userId);
      await requireUserInTenant(service, userId, actor.tenantId);
      // B-GRV-USUARIO-ALVO-ESCOPO — fora do cruzamento de pátio/filial, 404 igual ao do UUID inexistente.
      const reach = await resolveUserTargetReach({ tenantId: actor.tenantId, actorUserId: actor.userId, targetUserId: userId });
      if (!canReadUserTarget(reach.actorScope, reach.targetScope, reach.sameUser)) throw userNotFound();
      const store = await createDefaultUserAccessScopeStore();
      const rows = await store.listByUserForTenant(userId, actor.tenantId);
      response.status(200).json({
        data: { userId, scopes: rows.map(toUserAccessScopeEntry) },
      });
    }),
  );

  router.put(
    "/:userId/access-scope",
    requirePermission("users.manage"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const userId = readRouteParam(request.params.userId);
      await requireUserInTenant(service, userId, actor.tenantId); // usuario-alvo=escopo-put-existencia
      // B-GRV-USUARIO-ALVO-ESCOPO — escrita "só dentro do dele": o restrito não mexe no próprio escopo, alvo
      // invisível é 404 uniforme, alvo visível maior que o ator é 403, e só se concede o que o ator alcança.
      const reach = await resolveUserTargetReach({ tenantId: actor.tenantId, actorUserId: actor.userId, targetUserId: userId });
      if (userId === actor.userId && !reach.actorScope.organizationWide) {
        throw new CoreSaasError(403, "FORBIDDEN", "own_scope_forbidden", "A restricted user cannot change their own access scope.");
      }
      if (!canReadUserTarget(reach.actorScope, reach.targetScope, reach.sameUser)) throw userNotFound();
      if (!canManageUserTarget(reach.actorScope, reach.targetScope, reach.sameUser)) {
        throw new CoreSaasError(403, "FORBIDDEN", "target_not_manageable", "The target user is outside the actor's access scope.");
      }
      const scopes = parseUserAccessScopesPayload((request.body ?? {}) as Record<string, unknown>);
      if (!canGrantUserAccessScopes(reach.actorScope, scopes)) {
        throw new CoreSaasError(403, "FORBIDDEN", "scope_not_grantable", "The requested access scope exceeds the actor's access scope.");
      }
      const store = await createDefaultUserAccessScopeStore();
      const rows = await store.replace({ tenantId: actor.tenantId, userId, actorUserId: actor.userId, scopes });
      response.status(200).json({
        data: { userId, scopes: rows.map(toUserAccessScopeEntry) },
      });
    }),
  );

  router.get(
    "/:userId",
    requirePermission("users.read"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const user = await service.getUserForTenant(
        readRouteParam(request.params.userId),
        actor.tenantId,
      );

      response.status(200).json({
        data: user,
      });
    }),
  );

  return router;
}
