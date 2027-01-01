import type { ScreenGrantPolicy } from "../permissions/individual-grant-policy.js";
import type { Permission, Role } from "../permissions/catalog.js";
import type { UserAccessScopeRequest } from "../access-scope/user-access-scope.js";

export type TenantStatus = "active" | "inactive";
export type UserStatus = "active" | "inactive";

export type Tenant = {
  readonly id: string;
  readonly name: string;
  readonly document?: string;
  readonly status: TenantStatus;
  readonly modules: readonly string[];
  readonly createdAt: Date;
};

export type UserTeam = {
  readonly id: string;
  readonly name: string;
  readonly type: string;
};
export type User = {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly email: string;
  readonly roles: readonly Role[];
  readonly branchIds: readonly string[];
  readonly teams: readonly UserTeam[];
  readonly status: UserStatus;
  readonly createdAt: Date;
};

export type LegacyRoleUsage = {
  readonly label: string;
  readonly roles: readonly string[];
  readonly status: "mapped" | "unmatched" | "pending";
  readonly accounts: number;
};

export type LegacyUserSummary = {
  readonly reference: string;
  readonly userId: string | null;
  readonly name: string | null;
  readonly email: string | null;
  readonly status: string;
  readonly reason: string;
  readonly lastActivityAt: Date | null;
  readonly nextAction: string;
};

// B-USERS-ACESSO-SEG (S2, UEM-01) — o usuário recém-criado e a senha PROVISÓRIA dele, devolvida UMA vez: só no
// 201 da criação. Nenhuma leitura (`User`) carrega este campo, e o valor em claro não é guardado em lugar nenhum
// (o banco tem só o hash). No modo memória não há credencial local, e o campo não vem.
export type CreatedUser = User & { readonly temporaryPassword?: string };

// A credencial inicial que o store grava na MESMA transação da criação do usuário: só o hash da provisória.
export type InitialCredentialInput = {
  readonly passwordHash: string;
  readonly passwordAlgorithm: string;
};

export type AuditEvent = {
  readonly id: string;
  readonly action: string;
  readonly actor_user_id: string;
  readonly tenant_id: string;
  readonly timestamp: Date;
  readonly metadata?: Readonly<Record<string, unknown>>;
};

export type FinancialAuditFilters = {
  readonly action?: string;
  readonly actorId?: string;
  readonly from?: Date;
  readonly to?: Date;
};

export type FinancialAuditQuery = FinancialAuditFilters & {
  /** Autores que quem lê enxerga; obrigatório para ninguém chamar sem recorte. */
  readonly visibleActorIds: readonly string[];
  readonly limit: number;
  readonly offset: number;
};

export type FinancialAuditPage = {
  readonly events: ReadonlyArray<AuditEvent & { readonly actorLabel: string }>;
  readonly total: number;
};

export const FINANCIAL_ADJUSTMENT_ACTIONS = [
  "charging.settlement_reversed",
  "cheque.cancelled",
  "cheque.deleted",
  "financial_account.deleted",
  "financial_entry.deleted",
  "financial_entry.reversed",
  "financial_title.deleted",
  "work_order.financial_item_deleted",
] as const;

export function isFinancialCancellation(event: AuditEvent): boolean {
  return event.action === "financial_title.status_changed" && event.metadata?.status === "cancelled";
}

export function financialAuditActorLabel(actorId: string, name?: string): string {
  if (!actorId || actorId === "system") return "Sistema";
  const label = name?.trim();
  if (!label || !/^[\p{L}\p{M} .'’-]+$/u.test(label)) return "Usuário";
  return label;
}

export type AuthenticatedActor = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
  readonly explicitPermissions: boolean;
};

export type CreateTenantInput = {
  readonly name: string;
  readonly document?: string;
  readonly status?: TenantStatus;
  readonly modules?: readonly string[];
  readonly actorUserId?: string;
};

export type CreateUserInput = {
  readonly tenantId: string;
  readonly name: string;
  readonly email: string;
  readonly roles: readonly string[];
  readonly branchIds?: readonly string[];
  readonly status?: UserStatus;
  // B-USUARIOS-POR-PATIO F2 (D-DONO-2312-DADO-PESSOAL-48-HORAS) — CPF do cadastro novo, SÓ dígitos. A rota o exige
  // e valida (422 cpf_required/cpf_invalid); o console de provisionamento não o envia (o administrador inicial nasce
  // sem CPF). Nunca retorna em `User` nem em auditoria.
  readonly cpf?: string;
  readonly actorUserId?: string;
  // B-SEG-ADMIN-ESCOPO — só o console da plataforma preenche (nunca o corpo de uma rota): o administrador criado numa
  // organização sem nenhum usuário ativo de alcance total nasce com ORGANIZATION. Exige o perfil `tenant_admin`.
  readonly firstManagerScope?: "organization";
  // Quem criou pelo console. Não é usuário da organização, por isso não cabe em `actorUserId`: vai só à auditoria.
  readonly platformActorUserId?: string;
  // B-USUARIOS-POR-PATIO F2 — o alcance gravado na MESMA transação da criação (empresa inteira, filial ou pátio).
  // Ausente: a rota não mandou; a exigência de alcance vive no store (422 access_scope_required pela linha gravada).
  readonly scopes?: readonly UserAccessScopeRequest[];
};

export type GrantUserAccessInput = {
  readonly tenantId: string;
  readonly name: string;
  readonly email: string;
  readonly actorUserId?: string;
  // B-USUARIOS-POR-PATIO F2 (D-DONO-2312-DADO-PESSOAL-48-HORAS) — CPF do cadastro novo, SÓ dígitos. A rota o exige e
  // valida também em "dar acesso" (422 cpf_required/cpf_invalid). Nunca retorna em `User` nem em auditoria.
  readonly cpf?: string;
  // B-USUARIOS-POR-PATIO F2 — idem à criação: "dar acesso" também grava o alcance na mesma transação.
  readonly scopes?: readonly UserAccessScopeRequest[];
};

// Usado somente na transação da nomeação de gestor. A rota de concessão não recebe estes campos.
export type InternalGroupManagerAccessInput = GrantUserAccessInput & {
  readonly asGroupManager: true;
  readonly groupManagerGrantId: string;
  readonly groupId: string;
  readonly today: string;
};

// B-APP-ORG-2S (S2a) — `identityId` e `originTenantId` sao de uso interno do processo: a rota
// devolve so `user` (allowlist, G1/MS9).
export type GrantedUserAccess = {
  readonly user: User;
  readonly identityId: string;
  readonly originTenantId: string;
};

export type UpdateUserInput = {
  readonly userId: string;
  readonly tenantId: string;
  readonly name?: string;
  readonly roles?: readonly string[];
  readonly expectedRoles?: readonly string[] | null;
  readonly status?: UserStatus;
};

// B-USERS-CONCESSAO-PAINEL (§2.3) — conceder (`granted: true`) ou retirar (`false`) SÓ o papel `organization_view`.
// Nenhum papel, nome ou status vem de fora: o papel é uma constante do servidor e o tenant vem do claim.
export type SetOrganizationViewInput = {
  readonly userId: string;
  readonly tenantId: string;
  readonly granted: boolean;
};

export type UserPermissionGrantEffect = "allow" | "deny";

export type UserPermissionGrant = {
  readonly id: string;
  readonly userId: string;
  readonly permission: Permission;
  readonly effect: UserPermissionGrantEffect;
  readonly startsAt: Date;
  readonly expiresAt: Date | null;
  readonly revokedAt: Date | null;
  readonly reason: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly accessPolicy?: ScreenGrantPolicy | null;
};

export type UpsertUserPermissionGrantInput = {
  readonly accessMode?: "view" | "use";
  readonly moduleKey?: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly permission: string;
  readonly effect: UserPermissionGrantEffect;
  readonly startsAt?: Date;
  readonly expiresAt?: Date | null;
  readonly reason: string;
};

export type ListTenantOptions = {
  readonly status?: TenantStatus;
};

export type TenantMembership = {
  readonly tenant: Tenant;
  readonly user: User;
  // B-USERS-ACESSO-SEG (P-SESSAO-RESTRITA) — a marca `must_change_password` do PAR, preenchida só por
  // `findMembershipForIdentity` (a troca de organização, que assina token). A listagem não a lê.
  // Ausente conta como restrita no assinador (falha fechada).
  readonly mustChangePassword?: boolean;
};

// B-O6R-01 — candidato INTERNO do login sem organização: só o par (tenant, usuário). A lista
// nunca atravessa a borda da API; quem decide é a credencial (I1).
export type LoginCandidate = {
  readonly tenantId: string;
  readonly userId: string;
};

export class CoreSaasError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "CoreSaasError";
  }
}
