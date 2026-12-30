import type { RoleDefinition } from "../permissions/catalog.js";
import type {
  AuditEvent,
  AuthenticatedActor,
  CreateTenantInput,
  CreateUserInput,
  CreatedUser,
  FinancialAuditFilters,
  FinancialAuditPage,
  FinancialAuditQuery,
  GrantedUserAccess,
  GrantUserAccessInput,
  LegacyRoleUsage,
  LegacyUserSummary,
  ListTenantOptions,
  LoginCandidate,
  Tenant,
  TenantMembership,
  SetOrganizationViewInput,
  UpdateUserInput,
  User,
  UserPermissionGrant,
  UpsertUserPermissionGrantInput,
} from "../types/core-saas.types.js";
// B-O6R-01 — o ator dos fluxos de IDENTIDADE é o do JWT (auth.types.ts), NUNCA o homônimo
// deste módulo (request.tenantContext, forjável por header em dev/test). Import type-only,
// aliasado para não colidir com o AuthenticatedActor local.
import type { AuthenticatedActor as AuthJwtActor } from "../../auth/types/auth.types.js";

export type ICoreSaasService = {
  createTenant(input: CreateTenantInput, actor?: AuthenticatedActor): Promise<Tenant>;
  listTenantsForTenant(tenantId: string, options?: ListTenantOptions): Promise<Tenant[]>;
  getTenantForActor(tenantId: string, actorTenantId: string): Promise<Tenant>;

  // B-USERS-ACESSO-SEG (S2, UEM-01) — no modo Prisma, a criação devolve a senha PROVISÓRIA uma vez
  // (`temporaryPassword`); nenhuma leitura a devolve.
  createUser(input: CreateUserInput, actor?: AuthenticatedActor): Promise<CreatedUser>;
  grantUserAccess(input: GrantUserAccessInput, actor: AuthenticatedActor): Promise<GrantedUserAccess>;
  updateUser(input: UpdateUserInput, actor?: AuthenticatedActor): Promise<User>;
  // B-USERS-CONCESSAO-PAINEL (§2.3) — concede ou retira SÓ a "Visão da organização" (um vínculo), idempotente e auditado.
  setOrganizationView(input: SetOrganizationViewInput, actor?: AuthenticatedActor): Promise<User>;
  listUsersForTenant(tenantId: string): Promise<User[]>;
  listPendingInvitationUserIds(tenantId: string): Promise<readonly string[]>;
  listUsersWithSecondFactor(tenantId: string, userIds: readonly string[]): Promise<readonly string[] | undefined>;
  // B-USUARIO-CONVITE-EMAIL F5/Q6 (D-DONO-2712-CONVITE-VENCIDO-NA-LISTA) — usuários ATIVOS com convite vencido
  // (sem uso, sem revogação, `expires_at <= agora`) sem outro convite utilizável e sem senha própria, restritos ao
  // conjunto de ids já visíveis na lista. Devolve só os ids; o status gravado não muda.
  listExpiredInvitationUserIds(tenantId: string, userIds: readonly string[]): Promise<readonly string[]>;
  listLegacyUserSummariesForTenant(tenantId: string): Promise<LegacyUserSummary[]>;
  listLegacyRoleUsage(tenantId: string, visibleUserIds: readonly string[], wholeCompany: boolean): Promise<readonly LegacyRoleUsage[]>;
  listUsersWithAdjustments(tenantId: string, visibleUserIds: readonly string[], at: Date): Promise<readonly string[]>;
  // B-GRAVE-M02-404-ENTRE-ORGS — contrato de resolução do usuário-alvo: 404 UNIFORME. Um id sem
  // cadastro e um usuário de OUTRA organização produzem o MESMO erro (404 NOT_FOUND `user_not_found`,
  // mesma forma de mensagem), nos DOIS modos (memória e Prisma), na forma do `updateUser`. Responder
  // 403 `tenant_access_denied` para o alvo alheio é oráculo de existência entre organizações.
  getUserForTenant(userId: string, tenantId: string): Promise<User>;
  listUserPermissionGrants(userId: string, tenantId: string): Promise<UserPermissionGrant[]>;
  upsertUserPermissionGrant(
    input: UpsertUserPermissionGrantInput,
    actor: AuthenticatedActor,
  ): Promise<UserPermissionGrant>;
  revokeUserPermissionGrant(grantId: string, tenantId: string, actor: AuthenticatedActor): Promise<void>;

  listRoles(): Promise<RoleDefinition[]>;
  getRoleDefinition(role: string): Promise<RoleDefinition>;

  // B-O6R-01 (Ω6R-TEN-001) — `listTenantsForUserEmail` foi REMOVIDA: o e-mail nunca decide entre
  // organizações (I1). Os quatro consumidores migraram para os métodos abaixo.

  // Leitura PRÉ-autenticação (login sem organização): candidatos INTERNOS (tenant_id, user_id)
  // para o e-mail normalizado — a CREDENCIAL decide, nunca esta lista. Teto dentro da fonte
  // (MAX_LOGIN_CANDIDATES + 1 linhas no máximo); a lista nunca sai do processo.
  listLoginCandidates(email: string): Promise<LoginCandidate[]>;

  // Pós-autenticação: organizações da IDENTIDADE do ator (vínculos explícitos), com os filtros
  // de usuário ativo + organização ativa. Normaliza preguiçosamente o par do token (§3.4).
  listTenantsForIdentity(actor: AuthJwtActor): Promise<TenantMembership[]>;

  // Troca de organização (active-tenant): membership da organização pedida SOMENTE se a
  // identidade do ator tem vínculo nela. Ausência de vínculo/usuário inativo/organização
  // suspensa → null (a rota converte em 403 — fail-closed, jamais fallback por e-mail).
  findMembershipForIdentity(actor: AuthJwtActor, requestedTenantId: string): Promise<TenantMembership | null>;

  // Normalização preguiçosa do PAR DO TOKEN CORRENTE (exclusivamente — jamais usuário achado
  // por e-mail, jamais o usuário da organização pedida). Devolve o identity_id (dica para o
  // claim do JWT — nunca fonte de GUC/autorização) ou null quando o par não resolve.
  resolveIdentityForUser(actor: { readonly tenantId: string; readonly userId: string }): Promise<string | null>;

  getAuditEventsForTenant(tenantId: string): Promise<AuditEvent[]>;
  listFinancialAuditActorIds(tenantId: string, filters: FinancialAuditFilters): Promise<readonly string[]>;
  getFinancialAuditEvents(tenantId: string, query: FinancialAuditQuery): Promise<FinancialAuditPage>;
};
