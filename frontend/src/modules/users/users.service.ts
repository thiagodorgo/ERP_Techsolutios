import { isMockMode } from "../../config/env";
import { ApiError, apiData, apiRequest, type ApiReadOptions } from "../../services/api/client";
import { adaptProfilesResponse } from "../patios/profiles/profiles.adapter";
import { adaptBranchesResponse } from "../registry/branches/branches.adapter";
import { adaptTeamsResponse, isAdministrativeTeam } from "../registry/teams/teams.adapter";
import { parseScreenAccess, type UserScreenAccess } from "./screen-access.view-model";
import { adaptCreatedUserResponse, adaptPasswordResetResponse, adaptSecondFactorResetResponse, adaptUserOptionsResponse, adaptUserResponse, adaptUsersResponse } from "./users.adapter";
import { adaptUserPersonalPending, type UserPersonalPending } from "./personal-data-status";
import type { PersonalValues } from "../personal-data/personal-data";
import type {
  CreatedUserResult,
  PasswordResetResult,
  RoleDefinition,
  RoleDefinitionsData,
  SecondFactorResetResult,
  User,
  UserAccessGrantPayload,
  UserAccessScopeEntry,
  UserAccessScopeLoadState,
  UserAccessScopeOptionList,
  UserCreatePayload,
  UserOptionsData,
  UserUpdatePayload,
  UsersApiContext,
  UsersData,
  UsersFilters,
  UserPermissionGrant,
  WorkOrderCreateGrant,
} from "./users.types";

const pickupCorrectionPermission = "auction:pickup_authorization_revoke";

async function listPermissionGrants(context: UsersApiContext, userId: string, permission: string): Promise<UserPermissionGrant[]> {
  const data = await apiData<unknown>(`/users/${encodeURIComponent(userId)}/permission-grants`, context);
  if (!Array.isArray(data)) throw new Error("Invalid permission grants response");
  return data.filter((value): value is UserPermissionGrant => {
    if (!value || typeof value !== "object") throw new Error("Invalid permission grant");
    const grant = value as Record<string, unknown>;
    if (grant.permission !== permission) return false;
    if (typeof grant.id !== "string" || (grant.effect !== "allow" && grant.effect !== "deny") ||
      typeof grant.startsAt !== "string" || Number.isNaN(Date.parse(grant.startsAt)) ||
      !(grant.expiresAt === null || (typeof grant.expiresAt === "string" && !Number.isNaN(Date.parse(grant.expiresAt)))) ||
      !(grant.revokedAt === null || typeof grant.revokedAt === "string")) throw new Error("Invalid permission grant");
    return true;
  });
}

export function listWorkOrderCreateGrants(context: UsersApiContext, userId: string) {
  return listPermissionGrants(context, userId, "work_orders:create");
}

export async function readPickupCorrectionGrant(context: UsersApiContext, userId: string) {
  const grants = await listPermissionGrants(context, userId, pickupCorrectionPermission);
  const now = Date.now();
  const active = grants.filter((grant) => !grant.revokedAt && Date.parse(grant.startsAt) <= now &&
    (!grant.expiresAt || Date.parse(grant.expiresAt) > now));
  return active.find((grant) => grant.effect === "deny") ?? active.find((grant) => grant.effect === "allow") ?? null;
}

export async function grantPickupCorrection(context: UsersApiContext, userId: string, reason: string, expiresAt: string | null) {
  await apiRequest(`/users/${encodeURIComponent(userId)}/permission-grants`, {
    ...context,
    method: "POST",
    body: { permission: pickupCorrectionPermission, effect: "allow", reason, expiresAt },
  });
  return readPickupCorrectionGrant(context, userId);
}

export async function revokePickupCorrection(context: UsersApiContext, userId: string, grantId: string, reason: string) {
  await apiRequest(`/users/${encodeURIComponent(userId)}/permission-grants/${encodeURIComponent(grantId)}`, {
    ...context,
    method: "DELETE",
    body: { reason },
  });
  return readPickupCorrectionGrant(context, userId);
}

export async function setWorkOrderCreateGrant(context: UsersApiContext, userId: string, effect: "allow" | "deny", reason: string,
  expiresAt: string | null, oppositeId?: string, stillCurrent: () => boolean = () => true): Promise<WorkOrderCreateGrant[]> {
  const path = `/users/${encodeURIComponent(userId)}/permission-grants`;
  await apiRequest(path, { ...context, method: "POST", body: { permission: "work_orders:create", effect, reason, expiresAt } });
  if (!stillCurrent()) throw new Error("Context changed");
  if (oppositeId) await apiRequest(`${path}/${encodeURIComponent(oppositeId)}`, { ...context, method: "DELETE", body: { reason } });
  if (!stillCurrent()) throw new Error("Context changed");
  return listWorkOrderCreateGrants(context, userId);
}

// M11 — "Acessos por tela": o servidor calcula padrão do perfil, ajuste vigente e resultado; a tela só mostra e ajusta.
export async function readUserScreenAccess(context: UsersApiContext, userId: string): Promise<UserScreenAccess> {
  return parseScreenAccess(await apiData<unknown>(`/users/${encodeURIComponent(userId)}/screen-access`, context));
}

export async function setUserScreenGrant(context: UsersApiContext, userId: string, screenId: string,
  effect: "allow" | "deny", reason: string, expiresAt: string | null, accessMode: "view" | "use" = "view", moduleKey?: string): Promise<void> {
  await apiRequest(`/users/${encodeURIComponent(userId)}/permission-grants`, {
    ...context, method: "POST", body: { permission: `screen:${screenId}`, effect, reason, expiresAt, accessMode, ...(moduleKey ? { moduleKey } : {}) },
  });
}

export async function restoreUserScreenGrant(context: UsersApiContext, userId: string, grantId: string, reason: string): Promise<void> {
  await apiRequest(`/users/${encodeURIComponent(userId)}/permission-grants/${encodeURIComponent(grantId)}`, {
    ...context, method: "DELETE", body: { reason },
  });
}

// B-LEG-M09-06d — POST /impound-late-entry-grants (perm late_entry:grant). Só a pessoa e o motivo: o dia é do servidor,
// e quem autoriza é o ator autenticado.
export async function grantLateEntry(context: UsersApiContext, requesterUserId: string, reason: string): Promise<void> {
  await apiRequest<unknown>("/impound-late-entry-grants", { ...context, method: "POST", body: { requesterUserId, reason } });
}

const EMPTY_PAGINATION = { limit: 20, offset: 0, total: 0 } as const;

// D-007: nunca fabricar linhas. Modo mock → dataset vazio; erro real → fallback vazio.
export async function listUsersFromApi(context: UsersApiContext, params: Partial<UsersFilters> = {}): Promise<UsersData> {
  if (isMockMode()) {
    return { items: [], pagination: { ...EMPTY_PAGINATION }, source: "mock" };
  }

  try {
    const response = await apiRequest<unknown>(`/users${buildQuery(params)}`, context);
    return adaptUsersResponse(response, "api");
  } catch (error) {
    // B-LEG-M11-06 (VOLTA A2) — 401/403 não é falha transitória: o hook não pode reter a última carga.
    const forbidden = error instanceof ApiError && (error.status === 401 || error.status === 403);
    return {
      items: [],
      pagination: { ...EMPTY_PAGINATION },
      source: "fallback",
      fallbackReason: forbidden ? "Seu perfil não consulta os usuários desta organização." : "Não foi possível consultar os usuários.",
      forbidden,
    };
  }
}

// B-USUARIOS-POR-PATIO F2 — GET /users/options (perm users.read): seletor enxuto de pessoas. 403 vira `forbidden`,
// erro vira `fallback`, e o mock devolve vazio (D-007: nunca fabricar).
export async function listUserOptions(
  context: UsersApiContext,
  search?: string,
  purpose?: "dispatch",
): Promise<UserOptionsData> {
  if (isMockMode()) return { items: [], source: "mock" };
  try {
    const query = new URLSearchParams();
    if (search) query.set("search", search);
    if (purpose) query.set("purpose", purpose);
    const response = await apiRequest<unknown>(`/users/options${query.size ? `?${query}` : ""}`, context);
    return { items: adaptUserOptionsResponse(response), source: "api" };
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return { items: [], source: "forbidden" };
    return { items: [], source: "fallback" };
  }
}

// POST /users (perm users.manage) → 201 com a senha provisória UMA vez (`temporaryPassword`). O 409 `email_in_group`
// (B-APP-ORG-2S) sobe como ApiError com o `reason`; a tela oferece dar acesso ao login que já existe.
export async function createUser(context: UsersApiContext, payload: UserCreatePayload): Promise<CreatedUserResult> {
  const response = await apiRequest<unknown>("/users", {
    ...context,
    method: "POST",
    body: {
      name: payload.name,
      email: payload.email,
      cpf: payload.cpf,
      roles: payload.roles,
      ...(payload.branchIds ? { branchIds: payload.branchIds } : {}),
      ...(payload.status ? { status: payload.status } : {}),
      ...(payload.scopes !== undefined ? accessScopeRequestBody(payload.scopes) : {}),
    },
  });
  return adaptCreatedUserResponse(response);
}

// B-APP-ORG-2S (S3) — POST /users/access-grants (perm users.manage, plano 1.8 §3.1): liga a ESTE pátio o login que já
// existe em outro pátio do grupo. Corpo só `{ email, name }`: o perfil é fixo no servidor e a organização vem do ator.
export async function grantUserAccess(context: UsersApiContext, payload: UserAccessGrantPayload): Promise<User | null> {
  const response = await apiRequest<unknown>("/users/access-grants", {
    ...context,
    method: "POST",
    body: {
      email: payload.email,
      name: payload.name,
      cpf: payload.cpf,
      ...(payload.scopes !== undefined ? accessScopeRequestBody(payload.scopes) : {}),
    },
  });
  return adaptUserResponse(response);
}

// B-USUARIOS-POR-PATIO F2 — o corpo canônico do alcance (snake_case), compartilhado por criação, "dar acesso" e PUT.
export function accessScopeRequestBody(scopes: readonly UserAccessScopeEntry[]): { scopes: readonly { scope_type: string; resource_id: string | null }[] } {
  return { scopes: scopes.map((entry) => ({ scope_type: entry.scopeType, resource_id: entry.resourceId })) };
}

// B-APP-ORG-2S (S3) — POST /auth/users/:userId/reset-password (perm users.manage, plano 1.8.3 §2.3). Corpo VAZIO: a
// provisória é gerada pelo servidor e vem só nesta resposta. Resposta sem provisória → erro (falha fechada).
export async function resetUserPassword(context: UsersApiContext, userId: string): Promise<PasswordResetResult> {
  const response = await apiRequest<unknown>(`/auth/users/${encodeURIComponent(userId)}/reset-password`, {
    ...context,
    method: "POST",
  });
  const result = adaptPasswordResetResponse(response);
  if (!result) throw new Error("reset_without_temporary_password");
  return result;
}

// B-SENHA-CONVITE (F4) — POST /auth/users/:userId/invite (perm users.manage). Sem corpo; 202 = o e-mail saiu.
export async function resendInvitation(context: UsersApiContext, userId: string): Promise<void> {
  await apiRequest<unknown>(`/auth/users/${encodeURIComponent(userId)}/invite`, { ...context, method: "POST" });
}

// B-GRAVE-M11-2FA-RESET — POST /auth/users/:userId/reset-second-factor (perm users.manage). Corpo
// VAZIO: o servidor revoga o autenticador, os códigos de recuperação não usados, os desafios abertos
// e as sessões do alvo, e devolve só contagens. Resposta sem `user_id` → erro (falha fechada).
export async function resetUserSecondFactor(context: UsersApiContext, userId: string): Promise<SecondFactorResetResult> {
  const response = await apiRequest<unknown>(`/auth/users/${encodeURIComponent(userId)}/reset-second-factor`, {
    ...context,
    method: "POST",
  });
  const result = adaptSecondFactorResetResponse(response);
  if (!result) throw new Error("second_factor_reset_without_user_id");
  return result;
}

// GET /users/:id (users.read) → cadastro atual antes da edição.
export async function getUserDetails(context: UsersApiContext, id: string, options?: ApiReadOptions): Promise<User | null> {
  const response = await apiRequest<unknown>(`/users/${encodeURIComponent(id)}`, { ...context, ...options });
  return adaptUserResponse(response);
}

// PATCH /users/:id (perm users.manage) → edição de nome/papéis e ativação/desativação lógica.
export async function updateUser(context: UsersApiContext, id: string, patch: UserUpdatePayload): Promise<User | null> {
  const response = await apiRequest<unknown>(`/users/${id}`, {
    ...context,
    method: "PATCH",
    body: patch,
  });
  return adaptUserResponse(response);
}

// PUT/DELETE estreitos: concedem ou retiram somente a Visão da organização; nenhum dado vem do corpo.
export async function setOrganizationView(context: UsersApiContext, id: string, granted: boolean): Promise<User | null> {
  const response = await apiRequest<unknown>(`/users/${id}/organization-view`, {
    ...context,
    method: granted ? "PUT" : "DELETE",
  });
  return adaptUserResponse(response);
}

// B-J2-M09-07 — caminho das rotas de escopo (GET/PUT /users/:userId/access-scope, perm users.manage). O id do alvo
// entra sempre por encodeURIComponent; a âncora literal única vive aqui para as duas funções de serviço.
function accessScopePath(userId: string): string {
  return `/users/${encodeURIComponent(userId)}/access-scope`;
}

// GET /users/:userId/access-scope (perm users.manage) → lê o escopo de acesso do alvo. Desembrulha o envelope
// { data: { scopes } }; cada entrada já vem em camelCase ({ scopeType, resourceId } — toUserAccessScopeEntry).
export async function getUserAccessScope(context: UsersApiContext, userId: string, options?: ApiReadOptions): Promise<UserAccessScopeEntry[]> {
  const path = accessScopePath(userId);
  const payload = await apiData<{ scopes: UserAccessScopeEntry[] }>(path, { ...context, ...options });
  if (!Array.isArray(payload.scopes)) throw new Error("Invalid user access scope response");
  return payload.scopes;
}

// PUT /users/:userId/access-scope (perm users.manage) → substitui o conjunto inteiro de concessões do alvo. Corpo
// expected_scopes leva o conjunto lido na abertura; scopes leva o conjunto desejado.
export async function updateUserAccessScope(
  context: UsersApiContext,
  userId: string,
  scopes: readonly UserAccessScopeEntry[],
  expectedScopes: readonly UserAccessScopeEntry[],
): Promise<UserAccessScopeEntry[]> {
  const path = accessScopePath(userId);
  const body = {
    scopes: scopes.map((entry) => ({ scope_type: entry.scopeType, resource_id: entry.resourceId })),
    expected_scopes: expectedScopes,
  };
  const payload = await apiData<{ scopes: UserAccessScopeEntry[] }>(path, { ...context, method: "PUT", body });
  return payload.scopes;
}

// B-J2-M09-07 — traduz o erro da rota de escopo para uma mensagem ancorada no campo (sem engolir falha; o campo fica
// em "scope" e a tela permanece aberta). 422 = validação; 403 = permissão/alcance; 404 = alvo fora do alcance.
export function interpretAccessScopeSaveError(error: unknown): { field: "scope"; message: string } {
  const status = error instanceof ApiError ? error.status : undefined;
  if (error instanceof ApiError && error.reason === "last_org_wide_admin") {
    return { field: "scope", message: "Esta pessoa é a única que administra a empresa inteira. Dê esse acesso a outra pessoa antes de alterar seu acesso." };
  }
  if (status === 422) return { field: "scope", message: "Escopo de acesso inválido." };
  if (status === 403) return { field: "scope", message: "Seu perfil não pode alterar o escopo deste usuário." };
  if (status === 404) return { field: "scope", message: "Usuário não encontrado." };
  return { field: "scope", message: "Não foi possível salvar o escopo de acesso." };
}

// B-J2-M09-07 — portão do salvar: só a leitura "loaded" autoriza o PUT (fecha a janela do A-01 — um GET pendente ou
// falho não pode virar PUT { scopes: [] } e apagar pátio/setor/delegacia/UOP inteiros).
export function canPersistUserAccessScope(state: UserAccessScopeLoadState): boolean {
  return state === "loaded";
}

export function sameUserAccessScope(left: readonly UserAccessScopeEntry[], right: readonly UserAccessScopeEntry[]): boolean {
  const keys = new Set(left.map(({ scopeType, resourceId }) => JSON.stringify([scopeType, resourceId])));
  return left.length === right.length && right.every(({ scopeType, resourceId }) => keys.has(JSON.stringify([scopeType, resourceId])));
}

export function initialUserAccessScopes(scopes: readonly UserAccessScopeEntry[], wholeCompany?: boolean): UserAccessScopeEntry[] {
  return scopes.filter(({ scopeType }) => scopeType === "YARD" || (
    wholeCompany !== false && (scopeType === "ORGANIZATION" || scopeType === "BRANCH")
  ));
}

type ScopeOptionsPage = {
  readonly items: readonly (UserAccessScopeOptionList["items"][number] & { readonly hidden?: boolean })[];
  readonly pagination: { readonly total: number; readonly offset: number; readonly limit: number };
};

export async function listUserAccessScopeOptions(context: UsersApiContext, options?: ApiReadOptions) {
  const request = { ...context, ...options };
  async function list(loadPage: (offset: number) => Promise<unknown>, adapt: (response: unknown) => ScopeOptionsPage): Promise<UserAccessScopeOptionList> {
    if (isMockMode()) return { source: "mock", items: [] };
    const items = new Map<string, string>();
    try {
      for (let offset = 0; ;) {
        const page = adapt(await loadPage(offset));
        for (const { id, name, hidden } of page.items) {
          if (!hidden) items.set(id, name);
        }
        if (page.pagination.offset !== offset) throw new Error("Unexpected catalog page");
        if (offset + page.pagination.limit >= page.pagination.total) break;
        if (page.items.length === 0 || page.pagination.limit < 1) throw new Error("Incomplete catalog page");
        offset += page.pagination.limit;
      }
      return { source: "api", items: Array.from(items, ([id, name]) => ({ id, name })) };
    } catch {
      return { source: "fallback", items: [] };
    }
  }

  const [BRANCH, TEAM, AUTHORITY] = await Promise.all([
    list((offset) => apiRequest<unknown>(offset ? `/branches?offset=${offset}` : "/branches", request), adaptBranchesResponse),
    list((offset) => apiRequest<unknown>(offset ? `/teams?offset=${offset}` : "/teams", request), (response) => {
      const page = adaptTeamsResponse(response);
      return { ...page, items: page.items.map(({ id, name, type }) => ({
        id, name, hidden: isAdministrativeTeam({ type }),
      })) };
    }),
    list((offset) => apiRequest<unknown>(offset ? `/jurisdiction-profiles?offset=${offset}` : "/jurisdiction-profiles", request), adaptProfilesResponse),
  ]);
  return { BRANCH, TEAM, AUTHORITY };
}

function buildQuery(params: Partial<UsersFilters>): string {
  const query = new URLSearchParams();
  const search = params.search?.trim();
  if (search) query.set("search", search);
  if (params.limit && Number.isFinite(params.limit)) query.set("limit", String(params.limit));
  if (params.offset && Number.isFinite(params.offset)) query.set("offset", String(params.offset));
  return query.size ? `?${query.toString()}` : "";
}

// B-LEG-M11-06 — GET /roles (perm roles.manage, `src/modules/core-saas/routes/roles.routes.ts`): a definição REAL de cada
// perfil (perfil + permissões), base da matriz "quem pode o quê" da aparência C. Rota existente; nada é inventado no
// cliente. Mock → lista vazia; 403 → `forbidden`; erro → `fallback` (a tela diz que a matriz não carregou).
export async function listRoleDefinitions(context: UsersApiContext, withUserCounts = false): Promise<RoleDefinitionsData> {
  if (isMockMode()) return { roles: [], source: "mock" };
  try {
    const path = withUserCounts ? "/roles?include=userCounts" : "/roles";
    const response = await apiRequest<{ data: unknown; usage?: RoleDefinitionsData["usage"] }>(path, context);
    return { roles: adaptRoleDefinitions(response.data), usage: response.usage, source: "api" };
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return { roles: [], source: "forbidden" };
    return { roles: [], source: "fallback" };
  }
}

function adaptRoleDefinitions(raw: unknown): RoleDefinition[] {
  if (!Array.isArray(raw)) return [];
  const out: RoleDefinition[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    if (typeof row.role !== "string" || !Array.isArray(row.permissions)) continue;
    const userCount = row.userCount;
    const adjustedUserCount = row.adjustedUserCount;
    out.push({
      role: row.role,
      permissions: row.permissions.filter((p): p is string => typeof p === "string"),
      ...(typeof userCount === "number" && Number.isSafeInteger(userCount) && userCount >= 0 ? { userCount } : {}),
      ...(typeof adjustedUserCount === "number" && Number.isSafeInteger(adjustedUserCount) && adjustedUserCount >= 0 ? { adjustedUserCount } : {}),
    });
  }
  return out;
}

// B-CADASTROS F11 — GET /users/personal-data-status (perm users.read) e PATCH /users/:userId/personal-data (users.manage).
export async function listPersonalDataStatus(context: UsersApiContext): Promise<ReadonlyMap<string, UserPersonalPending>> {
  if (isMockMode()) return new Map();
  return adaptUserPersonalPending(await apiData<unknown>("/users/personal-data-status", context));
}

export async function completeUserPersonalData(context: UsersApiContext, userId: string, patch: PersonalValues): Promise<void> {
  await apiRequest<unknown>(`/users/${encodeURIComponent(userId)}/personal-data`, { ...context, method: "PATCH", body: patch });
}
