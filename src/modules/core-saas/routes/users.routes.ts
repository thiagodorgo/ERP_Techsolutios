import { requireIndividualGrantRole } from "../permissions/individual-grant-policy.js";
import { Router, type Request } from "express";
import { env } from "../../../config/env.js";
import { withTenantRls } from "../../../database/rls.js";
import { getEmailChangeService } from "../../auth/auth-runtime.js";
import { FIELD_DISPATCH_TARGET_ROLES } from "../../field-dispatch/field-dispatch.types.js";

import {
  canGrantUserAccessScopes,
  canManageUserTarget,
  canReadUserTarget,
  isSamePerson,
  scopesNotHeld,
  type UserAccessScopeRequest,
} from "../access-scope/user-access-scope.js";
import { resolveUserTargetReach, resolveUsersReach } from "../access-scope/user-target-reach.js";
import {
  sendCreationInvitation,
  withCreationInvitation,
} from "../../auth/services/creation-invitation.js";
import { requireAnyPermission, requirePermission, requireRole, requireTenantContext } from "../middleware/rbac.middleware.js";
import { listProtectedGroupManagerIds, type UserWriteActor } from "../services/group-manager-guard.js";
import type { ICoreSaasService } from "../services/core-saas-service.interface.js";
import {
  createDefaultUserAccessScopeStore,
  parseUserAccessScopesPayload,
  toUserAccessScopeEntry,
} from "../services/user-access-scope.service.js";
import { assignableRolesFor, targetNotManageableError } from "../services/tenant-admin-guard.js";
import { CoreSaasError, type AuthenticatedActor, type UpdateUserInput, type User, type UserStatus } from "../types/core-saas.types.js";
import { isValidCpf } from "../../parties/party.validators.js";
import {
  handleAsyncRoute,
  readRouteParam,
  readString,
  readStringArray,
} from "./http.js";
import { registerPersonalDataRoutes } from "./personal-data.routes.js";
import { readUserScreenAccess } from "./users-screen-access.js";

// B-USUARIOS-POR-PATIO F2/F8 — o alcance pedido na criação: empresa inteira, filial, pátio e grupo de pátios (o mesmo
// conjunto do store; grupo, só quem tem a empresa inteira concede). Equipe e autoridade ficam
// para a edição (422 scope_type_not_allowed). Ausente, a exigência de alcance fica com o store (access_scope_required).
const CREATION_SCOPE_TYPES = new Set(["ORGANIZATION", "BRANCH", "YARD", "YARD_GROUP"]);

// B-USUARIOS-POR-PATIO F2 (D-DONO-2312-DADO-PESSOAL-48-HORAS) — CPF obrigatório no cadastro novo. Aceita máscara
// (a rota normaliza para 11 dígitos) e valida os dígitos verificadores com o mesmo `isValidCpf` canônico das partes.
// Ausente ou inválido: 422 e a pessoa não nasce; o CPF nunca volta na resposta nem vai ao log.
function readCpf(body: Record<string, unknown>): string {
  const cpf = (typeof body.cpf === "string" ? body.cpf : "").replace(/\D/g, "");
  if (!cpf) {
    throw new CoreSaasError(422, "UNPROCESSABLE_ENTITY", "cpf_required", "O CPF é obrigatório para criar a pessoa.");
  }
  if (!isValidCpf(cpf)) {
    throw new CoreSaasError(422, "UNPROCESSABLE_ENTITY", "cpf_invalid", "O CPF informado é inválido.");
  }
  return cpf;
}

function parseCreationScopes(body: Record<string, unknown>): ReturnType<typeof parseUserAccessScopesPayload> | undefined {
  if (body.scopes === undefined) return undefined;
  const scopes = parseUserAccessScopesPayload(body);
  if (scopes.some((entry) => !CREATION_SCOPE_TYPES.has(entry.scopeType))) {
    throw new CoreSaasError(
      422,
      "UNPROCESSABLE_ENTITY",
      "scope_type_not_allowed",
      "Na criação, o alcance aceita somente empresa inteira, filial, pátio ou grupo de pátios.",
    );
  }
  return scopes;
}

// Antes de gravar: o ator só concede o que ele mesmo alcança (a conta efetiva já inclui a filial antiga e os pátios
// derivados dela). No servidor em memória o alcance vale empresa inteira e tudo passa, como na trava.
// B-DEVADMUNICO-2412 (P-VOTOS-2512-32) — os `branchIds` (a filial legada do cadastro) passam pela MESMA conferência de
// concessão: cada filial pedida vira um pedido de BRANCH, e quem não alcança a filial recebe o mesmo 403 da filial/pátio
// fora do alcance; nada é gravado.
async function assertMayGrantCreationScopes(
  actor: AuthenticatedActor & { readonly tenantId: string },
  scopes: readonly UserAccessScopeRequest[],
  branchIds: readonly string[],
): Promise<void> {
  const entries: readonly UserAccessScopeRequest[] = [
    ...scopes,
    ...branchIds.map((branchId) => ({ scopeType: "BRANCH" as const, resourceId: branchId })),
  ];
  if (entries.length === 0) return;
  const reach = await resolveUsersReach({ tenantId: actor.tenantId, actorUserId: actor.userId, userIds: [] });
  if (!canGrantUserAccessScopes(reach.actorScope, entries)) {
    throw new CoreSaasError(403, "FORBIDDEN", "scope_not_grantable", "The requested access scope exceeds the actor's access scope."); // USR-PATIO:criar-concede
  }
}

function authenticatedWriter(request: Request): UserWriteActor {
  return { ...requireTenantContext(request), authenticatedActor: request.actor };
}

// B-USUARIO-CONVITE-EMAIL (d1) — leitura em lote da proteção do gestor de grupo (a MESMA regra que recusa o ato com 403
// `target_not_manageable`), para a lista marcar quem não pode ser gerido. Em memória não há associação vigente: ninguém
// é protegido (o servidor em memória também não recusa). No Prisma, sob o GUC da organização (`withTenantRls`) e o
// contexto de identidade de cada alvo (dentro da guarda), com o cliente resolvido como em `user-target-reach.ts`.
export type ProtectedGroupManagerResolver = (viewer: UserWriteActor, targetUserIds: readonly string[]) => Promise<ReadonlySet<string>>;

const readProtectedGroupManagers: ProtectedGroupManagerResolver = async (viewer, targetUserIds) => {
  if (targetUserIds.length === 0 || env.CORE_SAAS_PERSISTENCE !== "prisma") return new Set();
  const database = await import("../../../database/prisma.js");
  const client = (globalThis as { prisma?: typeof database.prisma }).prisma ?? database.prisma;
  return withTenantRls(client, viewer.tenantId, (tx) => listProtectedGroupManagerIds(tx, viewer, targetUserIds));
};

function parseUsersListPage(query: Request["query"]): { limit: number; offset: number } {
  const read = (name: "limit" | "offset", fallback: number): number => {
    const value = query[name];
    if (value === undefined) return fallback;
    const parsed = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
    if (!Number.isSafeInteger(parsed) || parsed < (name === "limit" ? 1 : 0) || (name === "limit" && parsed > 100)) {
      throw new CoreSaasError(400, "BAD_REQUEST", `invalid_${name}`, "A paginação de usuários é inválida.");
    }
    return parsed;
  };
  if (query.search !== undefined && typeof query.search !== "string") {
    throw new CoreSaasError(400, "BAD_REQUEST", "invalid_search", "A busca de usuários é inválida.");
  }
  return { limit: read("limit", 20), offset: read("offset", 0) };
}

export function createUsersRouter(
  service: ICoreSaasService,
  resolveEmailChangeService: typeof getEmailChangeService = getEmailChangeService,
  resolveProtectedGroupManagers: ProtectedGroupManagerResolver = readProtectedGroupManagers,
): Router {
  const router = Router();
  registerPersonalDataRoutes(router);

  // B-LEG-M09-02 / B-GRAVE-M02-404-ENTRE-ORGS — resolução do usuário-alvo com 404 UNIFORME
  // (inexistente ≡ outro tenant). A primitiva `getUserForTenant` passa a responder 404 uniforme nos
  // DOIS modos (memória e Prisma); o colapso local abaixo continua de pé como DEFESA EM PROFUNDIDADE,
  // não como correção de um 403 cross-tenant que a primitiva não emite mais.
  const userNotFound = (): CoreSaasError =>
    new CoreSaasError(404, "NOT_FOUND", "user_not_found", "User was not found for this organization.");
  const requireUserInTenant = async (coreService: ICoreSaasService, userId: string, tenantId: string): Promise<User> => {
    try {
      return await coreService.getUserForTenant(userId, tenantId);
    } catch {
      throw userNotFound();
    }
  };

  // B-USERS-CONCESSAO-PAINEL — a mesma régua de alcance do PUT de `access-scope`: pessoa fora do alcance é 404 uniforme;
  // visível e maior que quem age é 403; e quem não vê a empresa inteira não dá a visão da empresa inteira a ninguém.
  const changeOrganizationView = async (actor: UserWriteActor, userId: string, granted: boolean) => {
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

  // B-USUARIOS-POR-PATIO — quem pede só vê a pessoa que cruza com ele; fora da vista, o mesmo 404 (código e texto, com o id
  // como veio no caminho) de quem não existe. Depois disto vale o id gravado: o do caminho pode vir em maiúsculas.
  const assertSees = async (
    actor: AuthenticatedActor & { readonly tenantId: string },
    user: User,
    requestedId: string,
    notFound = () => new CoreSaasError(404, "NOT_FOUND", "user_not_found", `User not found: ${requestedId}`),
  ) => {
    const reach = await resolveUsersReach({ tenantId: actor.tenantId, actorUserId: actor.userId, userIds: [user.id] });
    const sameUser = isSamePerson(user.id, actor.userId);
    if (!canReadUserTarget(reach.actorScope, reach.scopeOf(user.id), sameUser)) {
      throw notFound();
    }
    return canManageUserTarget(reach.actorScope, reach.scopeOf(user.id), sameUser);
  };
  const assertManages = async (actor: AuthenticatedActor & { readonly tenantId: string }, user: User, requestedId: string) => {
    if (!(await assertSees(actor, user, requestedId))) throw targetNotManageableError();
  };

  router.get(
    "/",
    requirePermission("users.read"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const { limit, offset } = parseUsersListPage(request.query);
      const everyone = await service.listUsersForTenant(actor.tenantId);
      const reach = await resolveUsersReach({ tenantId: actor.tenantId, actorUserId: actor.userId, userIds: everyone.map((user) => user.id) });
      const wholeCompany = reach.actorScope.organizationWide;
      const visible = everyone.filter((user) => canReadUserTarget(reach.actorScope, reach.scopeOf(user.id), isSamePerson(user.id, actor.userId)))
        .sort((left, right) => left.name.localeCompare(right.name, "pt-BR") || left.id.localeCompare(right.id)); // USR-PATIO:lista
      const search = typeof request.query.search === "string" ? request.query.search.trim().toLocaleLowerCase("pt-BR") : "";
      const matching = search
        ? visible.filter((user) => [user.name, user.email].some((value) => value.toLocaleLowerCase("pt-BR").includes(search)))
        : visible;
      const pageVisible = matching.slice(offset, offset + limit);
      const manageableByReach = (user: User): boolean => canManageUserTarget(reach.actorScope, reach.scopeOf(user.id), isSamePerson(user.id, actor.userId));
      // B-USUARIO-CONVITE-EMAIL (d1) — a lista diz a verdade sobre a proteção do gestor de grupo: quem a MESMA regra da
      // recusa (group-manager-guard) recusaria com 403 `target_not_manageable` não recebe o ato (manageable=false).
      // Consulta em lote só com os ids que o alcance já tornaria gerenciáveis (no máximo a página); falha na leitura
      // fecha: não oferece o ato para nenhum deles. Nenhuma permissão muda e nenhum ato novo é permitido.
      const manageableIds = pageVisible.filter(manageableByReach).map((user) => user.id);
      const protectedGroupManagers = await resolveProtectedGroupManagers(authenticatedWriter(request), manageableIds).catch(
        () => new Set(manageableIds), // falha na leitura = botão não oferecido
      );
      const users = pageVisible.map((user) => ({ ...user, manageable: manageableByReach(user) && !protectedGroupManagers.has(user.id) }));
      const scopeCandidates = users
        .filter((user) => user.manageable && (wholeCompany || !isSamePerson(user.id, actor.userId)))
        .map(({ id }) => id);
      const scopeEditors = actor.permissions.includes("users.manage") && scopeCandidates.length > 0
        ? await (await createDefaultUserAccessScopeStore()).scopeEditors({
          tenantId: actor.tenantId, actorUserId: actor.userId, actorRoles: actor.roles, targetIds: scopeCandidates,
        }).catch(() => new Set<string>())
        : new Set<string>();
      const secondFactorReaders = actor.permissions.includes("users.manage") ? new Set(scopeCandidates) : new Set<string>();
      const secondFactorIds = secondFactorReaders.size > 0
        ? await service.listUsersWithSecondFactor(actor.tenantId, [...secondFactorReaders]).catch(() => undefined)
        : undefined;
      const secondFactorEnabled = secondFactorIds === undefined ? undefined : new Set(secondFactorIds);
      const visibleIds = new Set(visible.map((user) => user.id));
      const pendingInvitationIds = new Set(await service.listPendingInvitationUserIds(actor.tenantId));
      // B-USUARIO-CONVITE-EMAIL F5/Q6 (D-DONO-2712-CONVITE-VENCIDO-NA-LISTA) — vencido sem senha própria, em lote
      // só com os ids já visíveis depois do recorte de leitura; o reenvio segue com a sua autorização vigente.
      const expiredInvitationIds = new Set(await service.listExpiredInvitationUserIds(actor.tenantId, [...visibleIds]));
      const canReadLegacyArchive = actor.permissions.includes("legacy_archive:read_people");
      const legacyAccounts = canReadLegacyArchive
        ? await service.listLegacyUserSummariesForTenant(actor.tenantId)
        : undefined;
      // A conta do sistema antigo só aparece a quem não vê a empresa inteira quando é de pessoa que ele vê.
      const visibleLegacyAccounts = legacyAccounts?.filter((account) => wholeCompany || (account.userId !== null && visibleIds.has(account.userId))); // USR-PATIO:conta-antiga
      const publicLegacyAccounts = visibleLegacyAccounts?.map((account) => ({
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
        data: users.map((user) => ({
          ...user,
          canAdjustScope: scopeEditors.has(user.id),
          ...(secondFactorEnabled && secondFactorReaders.has(user.id)
            ? { secondFactorConfigured: secondFactorEnabled.has(user.id) }
            : {}),
          invitationPending: user.status === "active" && pendingInvitationIds.has(user.id),
          invitationExpired: user.status === "active" && expiredInvitationIds.has(user.id),
        })),
        pagination: { total: matching.length, limit, offset },
        viewer: {
          wholeCompany,
          assignableRoles: assignableRolesFor(actor.roles),
          ...(!wholeCompany && actor.permissions.includes("users.manage") ? { assignableScopeIds: {
            YARD: [...reach.actorScope.yardIds],
            BRANCH: [...reach.actorScope.branchIds],
            TEAM: [...reach.actorScope.teamIds],
            AUTHORITY: [...reach.actorScope.authorityIds],
          } } : {}),
        },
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
      // B-USUARIOS-POR-PATIO F2 — o alcance na criação (empresa inteira, filial ou pátio). O gestor só concede o que alcança.
      // B-DEVADMUNICO-2412 (P-VOTOS-2512-32) — branchIds entra na mesma conferência, antes de gravar qualquer coisa.
      const scopes = parseCreationScopes(body);
      const branchIds = readStringArray(body.branchIds);
      await assertMayGrantCreationScopes(actor, scopes ?? [], branchIds);
      const cpf = readCpf(body);
      const user = await service.createUser(
        {
          tenantId: actor.tenantId,
          name: readString(body.name),
          email: readString(body.email),
          cpf,
          roles: readStringArray(body.roles),
          branchIds,
          status: body.status === "inactive" ? "inactive" : undefined,
          ...(scopes !== undefined ? { scopes } : {}),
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
        viewer: { assignableRoles: assignableRolesFor(actor.roles) },
      });
    }),
  );

  router.post(
    "/access-grants",
    requirePermission("users.manage"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const body = request.body as Record<string, unknown>;
      const scopes = parseCreationScopes(body);
      await assertMayGrantCreationScopes(actor, scopes ?? [], []);
      const cpf = readCpf(body);
      const result = await service.grantUserAccess(
        {
          tenantId: actor.tenantId,
          name: readString(body.name),
          email: readString(body.email),
          cpf,
          ...(scopes !== undefined ? { scopes } : {}),
        },
        actor,
      );

      response.status(201).json({ data: { user: result.user }, viewer: { assignableRoles: assignableRolesFor(actor.roles) } });
    }),
  );

  router.post(
    "/:userId/email-change",
    requirePermission("users.manage"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const requestedId = readRouteParam(request.params.userId);
      const target = await service.getUserForTenant(requestedId, actor.tenantId);
      if (isSamePerson(target.id, actor.userId)) throw new CoreSaasError(403, "FORBIDDEN", "self_change_forbidden", "A pessoa não pode alterar o próprio e-mail.");
      await assertManages(actor, target, requestedId);
      const body = request.body as Record<string, unknown> | undefined;
      const result = await (await resolveEmailChangeService()).request({ tenantId: actor.tenantId, userId: target.id, actorUserId: actor.userId, newEmail: readString(body?.email) });
      response.status(202).json({ data: result });
    }),
  );

  router.delete(
    "/:userId/email-change",
    requirePermission("users.manage"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const requestedId = readRouteParam(request.params.userId);
      const target = await service.getUserForTenant(requestedId, actor.tenantId);
      if (isSamePerson(target.id, actor.userId)) throw new CoreSaasError(403, "FORBIDDEN", "self_change_forbidden", "A pessoa não pode alterar o próprio e-mail.");
      await assertManages(actor, target, requestedId);
      await (await resolveEmailChangeService()).cancel(actor.tenantId, target.id, actor.userId);
      response.status(204).end();
    }),
  );
  router.patch(
    "/:userId",
    requirePermission("users.manage"),
    handleAsyncRoute(async (request, response) => {
      const actor = authenticatedWriter(request);
      const body = request.body as Record<string, unknown>;
      // Antes de ler o corpo: um campo inválido responderia diferente para quem existe em outro pátio. Se a pessoa cabe no
      // alcance de quem edita, quem decide é a transação, sob a trava.
      const requestedId = readRouteParam(request.params.userId);
      const target = await service.getUserForTenant(requestedId, actor.tenantId);
      await assertSees(actor, target, requestedId); // USR-PATIO:editar-antes

      const input: UpdateUserInput = {
        userId: target.id,
        // Tenant comes from the authenticated claim; any tenant in the body is ignored.
        tenantId: actor.tenantId,
        ...(typeof body.name === "string" ? { name: readString(body.name) } : {}),
        ...("roles" in body ? {
          roles: readStringArray(body.roles),
          expectedRoles: parseExpectedUserRoles(body.expected_roles),
        } : {}),
        ...("status" in body ? { status: body.status as UserStatus } : {}),
      };

      const user = await service.updateUser(input, actor);

      response.status(200).json({
        data: user,
      });
    }, { databaseBusyReason: "user_edit_busy" }),
  );

  // B-USERS-CONCESSAO-PAINEL — conceder / retirar SÓ a "Visão da organização". O corpo é IGNORADO por inteiro (nenhum papel,
  // nome ou status vem dele); o tenant vem do claim. Quem chama precisa de `users:grant_organization_view`, não de `users.manage`.
  router.put(
    "/:userId/organization-view",
    requirePermission("users:grant_organization_view"), // B-USERS-CONCESSAO:put-gate
    handleAsyncRoute(async (request, response) => {
      const user = await changeOrganizationView(authenticatedWriter(request), readRouteParam(request.params.userId), true); // B-USERS-CONCESSAO:put
      response.status(200).json({ data: user });
    }),
  );
  router.delete(
    "/:userId/organization-view",
    requirePermission("users:grant_organization_view"), // B-USERS-CONCESSAO:delete-gate
    handleAsyncRoute(async (request, response) => {
      const user = await changeOrganizationView(authenticatedWriter(request), readRouteParam(request.params.userId), false); // B-USERS-CONCESSAO:delete
      response.status(200).json({ data: user });
    }),
  );

  router.get(
    "/:userId/permission-grants",
    requireIndividualGrantRole,
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const requestedId = readRouteParam(request.params.userId);
      const target = await requireUserInTenant(service, requestedId, actor.tenantId);
      await assertSees(actor, target, requestedId, userNotFound); // USR-PATIO:liberacoes-le
      response.status(200).json({
        data: await service.listUserPermissionGrants(target.id, actor.tenantId),
      });
    }),
  );

  router.get(
    "/:userId/screen-access",
    requireIndividualGrantRole,
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const requestedId = readRouteParam(request.params.userId);
      const target = await requireUserInTenant(service, requestedId, actor.tenantId);
      const manageable = await assertSees(actor, target, requestedId, userNotFound); // USR-PATIO:diagnostico-le
      response.status(200).json({ data: await readUserScreenAccess(service, target, authenticatedWriter(request), manageable) });
    }),
  );

  router.post(
    "/:userId/permission-grants",
    requireIndividualGrantRole,
    handleAsyncRoute(async (request, response) => {
      const actor = authenticatedWriter(request);
      const requestedId = readRouteParam(request.params.userId);
      const target = await requireUserInTenant(service, requestedId, actor.tenantId);
      await assertSees(actor, target, requestedId, userNotFound);
      if (env.CORE_SAAS_PERSISTENCE !== "prisma" && !isSamePerson(actor.userId, target.id)) await assertManages(actor, target, requestedId); // USR-PATIO:liberacoes-da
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
          userId: target.id,
          permission: readString(body.permission),
          accessMode: body.accessMode as "view" | "use" | undefined,
          moduleKey: body.moduleKey === undefined ? undefined : readString(body.moduleKey),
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
    requireIndividualGrantRole,
    handleAsyncRoute(async (request, response) => {
      const actor = authenticatedWriter(request);
      // CA-03 (M-03): o DELETE/restore exige motivo não branco no contrato da rota, igual ao upsert.
      const body = (request.body ?? {}) as Record<string, unknown>;
      const reason = readString(body.reason).trim();
      if (!reason) {
        throw new CoreSaasError(400, "BAD_REQUEST", "grant_reason_required", "Reason is required.");
      }
      // Resolve o usuário no mesmo tenant antes de revogar: id de outro tenant nunca vira oráculo.
      const requestedId = readRouteParam(request.params.userId);
      const target = await requireUserInTenant(service, requestedId, actor.tenantId);
      await assertSees(actor, target, requestedId, userNotFound);
      if (env.CORE_SAAS_PERSISTENCE !== "prisma" && !isSamePerson(actor.userId, target.id)) await assertManages(actor, target, requestedId); // USR-PATIO:liberacoes-tira
      const grantId = readRouteParam(request.params.grantId);
      // A liberação tem de ser desta pessoa; a de outra responde como a que não existe. O serviço confere de novo.
      const ownGrant = (await service.listUserPermissionGrants(target.id, actor.tenantId)).find((grant) => grant.id === grantId.toLowerCase());
      if (!ownGrant) throw new CoreSaasError(404, "NOT_FOUND", "grant_not_found", "Grant not found."); // USR-PATIO:liberacao-da-pessoa
      // A interface `ICoreSaasService` (fora do PERMITIDO) mantém 3 argumentos; os serviços aceitam dois a mais,
      // opcionais: o motivo, gravado na auditoria do restore (CA-03), e a pessoa dona da liberação.
      await (
        service as unknown as {
          revokeUserPermissionGrant(
            grantId: string,
            tenantId: string,
            actor: AuthenticatedActor,
            reason: string,
            userId: string,
          ): Promise<void>;
        }
      ).revokeUserPermissionGrant(
        grantId,
        actor.tenantId,
        actor,
        reason,
        target.id,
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
      const actor = authenticatedWriter(request);
      const { id: userId } = await requireUserInTenant(service, readRouteParam(request.params.userId), actor.tenantId); // usuario-alvo=escopo-put-existencia
      // B-GRV-USUARIO-ALVO-ESCOPO — escrita "só dentro do dele": o restrito não mexe no próprio escopo, alvo
      // invisível é 404 uniforme, alvo visível maior que o ator é 403, e só se concede o que o ator alcança.
      const reach = await resolveUserTargetReach({ tenantId: actor.tenantId, actorUserId: actor.userId, targetUserId: userId });
      if (isSamePerson(userId, actor.userId) && !reach.actorScope.organizationWide) {
        throw new CoreSaasError(403, "FORBIDDEN", "own_scope_forbidden", "A restricted user cannot change their own access scope.");
      }
      if (!canReadUserTarget(reach.actorScope, reach.targetScope, reach.sameUser)) throw userNotFound();
      if (!canManageUserTarget(reach.actorScope, reach.targetScope, reach.sameUser)) {
        throw new CoreSaasError(403, "FORBIDDEN", "target_not_manageable", "The target user is outside the actor's access scope.");
      }
      const body = (request.body ?? {}) as Record<string, unknown>;
      const scopes = parseUserAccessScopesPayload(body);
      const expectedScopes = body.expected_scopes === undefined
        ? null
        : parseUserAccessScopesPayload({ scopes: body.expected_scopes });
      const store = await createDefaultUserAccessScopeStore();
      // Manter o que a pessoa já tem não é dar. Aqui é só antecipação: a troca refaz a conta sob a trava.
      const held = (await store.listByUserForTenant(userId, actor.tenantId)).map(toUserAccessScopeEntry);
      if (!canGrantUserAccessScopes(reach.actorScope, scopesNotHeld(scopes, held))) {
        throw new CoreSaasError(403, "FORBIDDEN", "scope_not_grantable", "The requested access scope exceeds the actor's access scope.");
      }
      const rows = await store.replace({
        tenantId: actor.tenantId, userId, actor: actor.authenticatedActor,
        actorUserId: actor.userId, actorRoles: actor.roles, scopes, expectedScopes,
      });
      response.status(200).json({
        data: { userId, scopes: rows.map(toUserAccessScopeEntry) },
      });
    }, { databaseBusyReason: "user_edit_busy" }),
  );

  // B-USUARIOS-POR-PATIO F2 — seletor enxuto de pessoas (Nova OS, Equipes, Multas, Remunerações e avisos): só id, nome,
// situação e se tem equipe. Vem ANTES de `/:userId` para o literal "options" não ser capturado como id. Recorte idêntico
// ao da lista; quem não vê a pessoa não a recebe como opção.
  // Quem só despacha (field_dispatch:create, sem users.read) recebe a lista mínima: id e nome das pessoas ativas que podem
  // ser despachadas, qualquer que seja o filtro pedido. Sem users.read nada mais sai desta rota.
  router.get(
    "/options",
    requireAnyPermission(["users.read", "field_dispatch:create"]),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const everyone = await service.listUsersForTenant(actor.tenantId);
      const reach = await resolveUsersReach({ tenantId: actor.tenantId, actorUserId: actor.userId, userIds: everyone.map((user) => user.id) });
      const visible = everyone
        .filter((user) => canReadUserTarget(reach.actorScope, reach.scopeOf(user.id), user.id === actor.userId)); // USR-PATIO:seletor-recorte
      const search = typeof request.query.search === "string" ? request.query.search.trim().slice(0, 120).toLocaleLowerCase("pt-BR") : "";
      const readsUsers = actor.permissions.includes("users.read");
      const dispatchTargets = readsUsers && request.query.purpose !== "dispatch"
        ? visible
        : visible.filter((user) => (readsUsers || user.status === "active")
          && user.roles?.some((role) => (FIELD_DISPATCH_TARGET_ROLES as readonly string[]).includes(role)));
      const matching = search
        ? dispatchTargets.filter((user) => user.name.toLocaleLowerCase("pt-BR").includes(search))
            .sort((left, right) => left.name.localeCompare(right.name, "pt-BR"))
            .slice(0, 20)
        : dispatchTargets;
      const options = matching.map((user) => readsUsers
        ? { id: user.id, name: user.name, active: user.status === "active", hasTeam: (user.teams ?? []).length > 0 }
        : { id: user.id, name: user.name }); // USR-PATIO:seletor
      response.status(200).json({ data: options });
    }),
  );

  router.get(
    "/:userId",
    requirePermission("users.read"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const requestedId = readRouteParam(request.params.userId);
      const user = await service.getUserForTenant(requestedId, actor.tenantId);
      await assertSees(actor, user, requestedId); // USR-PATIO:detalhe

      response.status(200).json({
        data: user,
      });
    }),
  );

  return router;
}

function parseExpectedUserRoles(value: unknown): readonly string[] | null {
  if (value === undefined) return null;
  if (!Array.isArray(value) || !value.every((role): role is string => typeof role === "string")) {
    throw new CoreSaasError(400, "BAD_REQUEST", "user_roles_snapshot_invalid", "The roles snapshot must be an array of role keys.");
  }
  return value;
}
