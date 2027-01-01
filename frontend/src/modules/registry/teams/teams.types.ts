export type TeamMember = {
  readonly id: string;
  readonly userId: string;
  readonly userName: string | null;
  readonly roleInTeam: string | null;
};

export type Team = {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly leaderUserId: string | null;
  readonly leaderOutsideScope?: boolean;
  readonly branchId: string | null;
  readonly status: string;
  readonly notes: string | null;
  readonly isActive: boolean;
  readonly memberCount: number | null;
  readonly members: TeamMember[];
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type TeamsPagination = {
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
};

export type TeamsSource = "api" | "mock" | "fallback";

export type TeamsData = {
  /** O servidor recusou a leitura (401/403). */
  readonly refused?: boolean;
  readonly items: Team[];
  readonly pagination: TeamsPagination;
  readonly source: TeamsSource;
  readonly fallbackReason?: string;
};

export type TeamsStatusFilter = "all" | "active" | "inactive";

export type TeamsFilters = {
  readonly search: string;
  readonly isActive: TeamsStatusFilter;
  readonly onlyWithoutMembers?: boolean;
  // Janela de busca (parâmetro `limit` do backend); ordenação/paginação são client-side.
  readonly limit?: number;
  readonly offset?: number;
};

export type TeamsApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

export type TeamCreatePayload = {
  readonly name: string;
  readonly type?: "operational" | "administrative";
  readonly leaderUserId?: string;
  readonly branchId?: string;
  readonly status?: string;
  readonly notes?: string;
  readonly isActive?: boolean;
};

export type TeamUpdatePayload = Partial<TeamCreatePayload>;

export type TeamField = keyof TeamCreatePayload;

export type TeamFieldError = {
  readonly field: TeamField;
  readonly message: string;
};

export type TeamMemberPayload = {
  readonly userId: string;
  readonly roleInTeam?: string;
};

// Usuário da organização usado apenas para popular os seletores de líder e membros.
export type TenantUser = {
  readonly id: string;
  readonly name: string;
  // B-USUARIOS-POR-PATIO F2 — a fonte virou GET /users/options: só id, nome, situação e "tem equipe" atravessam.
  readonly active: boolean;
  readonly hasTeam: boolean;
};
