// F9 Usuários — tipos do módulo de gestão de acesso (papéis, situação) ligado a /api/v1/users.

// Enum real do backend: apenas active|inactive. "invited" é tolerado defensivamente para não
// fabricar dados caso o backend passe a emitir convites — nunca é inventado no cliente (D-007).
export type UserStatus = "active" | "inactive" | "invited";

// Situação gravável (POST/PATCH aceitam somente active|inactive).
export type UserWritableStatus = "active" | "inactive";

export type User = {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  // Chaves canônicas de papel (RBAC_MATRIX). Rótulo PT-BR é resolvido na camada de UI.
  readonly roles: string[];
  readonly branchIds: string[];
  readonly teams?: readonly { id: string; name: string; type: string }[];
  readonly status: UserStatus;
  readonly createdAt: string;
  // B-USUARIOS-POR-PATIO — quem age pode MEXER nesta pessoa (alcance permite; não fala de cargo). Só a lista traz.
  readonly manageable?: boolean;
  readonly canAdjustScope?: boolean;
  readonly secondFactorConfigured?: boolean;
  // B-USUARIO-CONVITE-EMAIL F5 — só a lista traz; ausente ou malformado conta como falso.
  readonly invitationPending?: boolean;
  readonly invitationExpired?: boolean;
};

/** O que a tela MOSTRA como situação (o `status` gravado não muda). */
export type UserSituation = UserStatus | "expired";

export type UsersPagination = {
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
};

export type UsersSource = "api" | "mock" | "fallback";

export type UsersData = {
  readonly items: User[];
  readonly pagination: UsersPagination;
  readonly source: UsersSource;
  readonly fallbackReason?: string;
  // B-LEG-M11-06 (VOLTA A2) — 401/403 na consulta: a lista sai e não vira "desatualizada".
  readonly forbidden?: boolean;
  // B-USUARIOS-POR-PATIO — envelope `viewer` da lista: quem age vê a empresa inteira, e quais perfis pode dar.
  readonly viewer?: UsersViewer;
};

export type AssignableScopeIds = Readonly<Record<"BRANCH" | "YARD" | "TEAM" | "AUTHORITY", readonly string[]>>;

export type UsersViewer = {
  readonly wholeCompany: boolean;
  readonly assignableRoles: string[];
  readonly assignableScopeIds?: AssignableScopeIds;
};

export type UsersStatusFilter = "all" | "active" | "inactive";

export type UsersFilters = {
  readonly search: string;
  readonly isActive: UsersStatusFilter;
  // Janela de busca (parâmetro `limit`); ordenação/paginação são client-side.
  readonly limit?: number;
  readonly offset?: number;
};

export type UsersApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

export type UserPermissionGrant = {
  readonly id: string;
  readonly permission: string;
  readonly effect: "allow" | "deny";
  readonly startsAt: string;
  readonly expiresAt: string | null;
  readonly revokedAt: string | null;
};

export type WorkOrderCreateGrant = UserPermissionGrant;

export type UserCreatePayload = {
  readonly name: string;
  readonly email: string;
  // B-USUARIOS-POR-PATIO F2 (D-DONO-2312-DADO-PESSOAL-48-HORAS) — CPF obrigatório no cadastro novo (só dígitos).
  readonly cpf: string;
  readonly roles: string[];
  readonly branchIds?: string[];
  readonly status?: UserWritableStatus;
  // B-USUARIOS-POR-PATIO F2 — o alcance da pessoa na mesma criação (empresa inteira, filial ou pátio).
  readonly scopes?: readonly UserAccessScopeEntry[];
};

export type UserUpdatePayload = {
  readonly name?: string;
  readonly roles?: string[];
  readonly expected_roles?: readonly string[];
  readonly status?: UserWritableStatus;
};

export type UserField = "name" | "email" | "cpf" | "roles" | "status" | "scope";

// B-J2-M09-07 — escopo de acesso do usuário (pátio, setor/filial, delegacia/órgão, UOP, organização). Contrato do
// backend (`UserAccessScopeType` = ORGANIZATION | BRANCH | YARD | TEAM | AUTHORITY); ORGANIZATION grava `resourceId: null`.
export type UserAccessScopeType = "ORGANIZATION" | "BRANCH" | "YARD" | "TEAM" | "AUTHORITY";

export type UserAccessScopeEntry = {
  readonly scopeType: UserAccessScopeType;
  readonly resourceId: string | null;
};

// Estado de carga do GET /users/:userId/access-scope. Só "loaded" renderiza o formulário e autoriza salvar
// (fecha a janela do PUT { scopes: [] } que apagaria todas as concessões com uma leitura pendente/falha).
export type UserAccessScopeLoadState = "loading" | "loaded" | "error";

// Uma lista de opções de uma dimensão (BRANCH/YARD/TEAM/AUTHORITY), vinda de um dos serviços de opção reusados.
// `source: "fallback"` (a fonte falhou) vira aviso visível no campo, nunca silêncio vazio.
export type UserAccessScopeOptionSource = "api" | "mock" | "fallback";

export type UserAccessScopeOptionItem = {
  readonly id: string;
  readonly name: string;
};

export type UserAccessScopeOptionList = {
  readonly source: UserAccessScopeOptionSource;
  readonly items: readonly UserAccessScopeOptionItem[];
  readonly fallbackReason?: string;
};

export type UserFieldError = {
  readonly field: UserField;
  readonly message: string;
};

// B-APP-ORG-2S (S3) — dar acesso a um login do grupo (`POST /users/access-grants`, plano 1.8 §3.1). O perfil é fixo
// no servidor (`field_technician`) e a organização vem do ator: o corpo leva só o e-mail e o nome.
export type UserAccessGrantPayload = {
  readonly email: string;
  readonly name: string;
  // B-USUARIOS-POR-PATIO F2 (D-DONO-2312-DADO-PESSOAL-48-HORAS) — CPF também é obrigatório no "dar acesso".
  readonly cpf: string;
  // B-USUARIOS-POR-PATIO F2 — "dar acesso" também grava o alcance.
  readonly scopes?: readonly UserAccessScopeEntry[];
};

// B-USUARIOS-POR-PATIO F2 — seletor enxuto GET /users/options: só id, nome, situação e se tem equipe.
export type UserOption = {
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
  readonly hasTeam: boolean;
};

export type UserOptionsData = {
  readonly items: readonly UserOption[];
  readonly source: "api" | "mock" | "fallback" | "forbidden";
};

// A criação devolve a senha provisória UMA vez, no 201 (`temporaryPassword`). Ela nunca entra na lista de usuários: o
// chamador a entrega ao diálogo da provisória e a descarta ao fechar.
// B-SENHA-CONVITE (F4) — o resultado do convite enviado na criação (`creation-invitation.ts`). `disabled` = envio de
// e-mail desligado: só nesse caso a senha provisória vem na resposta.
export type InvitationStatus = "sent" | "disabled" | "failed" | "rate_limited" | "not_sent_inactive";

export type CreatedUserResult = {
  readonly user: User | null;
  readonly temporaryPassword: string | null;
  readonly invitationStatus: InvitationStatus | null;
};

// `POST /auth/users/:userId/reset-password` (plano 1.8.3 §2.3): a provisória, uma vez, e quantos pátios ela atinge.
export type PasswordResetResult = {
  readonly temporaryPassword: string;
  readonly affectedPatios: number;
};

// B-GRAVE-M11-2FA-RESET — `POST /auth/users/:userId/reset-second-factor`: a resposta carrega só
// contagens, nenhum segredo. O autenticador novo é cadastrado pela própria pessoa no próximo acesso
// (o cadastro forçado do 05F) — nunca revelado a quem redefiniu.
export type SecondFactorResetResult = {
  readonly userId: string;
  readonly revokedEnrollments: number;
  readonly revokedSessions: number;
  readonly affectedPatios: number;
};

// B-LEG-M11-06 — definição de perfil devolvida por GET /roles (perfil + permissões do catálogo).
export type RoleDefinition = {
  readonly role: string;
  readonly permissions: readonly string[];
  readonly userCount?: number;
  readonly adjustedUserCount?: number;
};

export type LegacyProfileUsage = {
  readonly label: string;
  readonly roles: readonly string[];
  readonly status: "mapped" | "unmatched" | "pending";
  readonly accounts: number;
};

export type RoleUsage = {
  readonly adjustedUsers?: number;
  readonly legacyProfiles?: readonly LegacyProfileUsage[];
};

export type RoleDefinitionsData = {
  readonly roles: readonly RoleDefinition[];
  readonly usage?: RoleUsage;
  readonly source: "api" | "mock" | "fallback" | "forbidden";
};
