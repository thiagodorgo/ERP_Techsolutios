export const USER_ACCESS_SCOPE_TYPES = [
  "ORGANIZATION",
  "BRANCH",
  "YARD",
  "TEAM",
  "AUTHORITY",
  "YARD_GROUP",
] as const;

export type UserAccessScopeType = (typeof USER_ACCESS_SCOPE_TYPES)[number];

export type UserAccessScopeEntry = {
  readonly scopeType: UserAccessScopeType;
  readonly resourceId: string | null;
};

// Mora aqui, sem dependência, para a carga do legado gravar o alcance sem trazer o serviço (ambiente, cofre e grupo econômico).
export function toPersistedScopeRow(entry: UserAccessScopeEntry): {
  readonly scope_type: UserAccessScopeType;
  readonly branch_id: string | null;
  readonly yard_id: string | null;
  readonly team_id: string | null;
  readonly jurisdiction_profile_id: string | null;
  readonly yard_group_id: string | null;
} {
  return {
    scope_type: entry.scopeType,
    branch_id: entry.scopeType === "BRANCH" ? entry.resourceId : null,
    yard_id: entry.scopeType === "YARD" ? entry.resourceId : null,
    team_id: entry.scopeType === "TEAM" ? entry.resourceId : null,
    jurisdiction_profile_id: entry.scopeType === "AUTHORITY" ? entry.resourceId : null,
    yard_group_id: entry.scopeType === "YARD_GROUP" ? entry.resourceId : null,
  };
}

export type UserAccessScope = {
  readonly type: UserAccessScopeType;
  readonly resourceId: string | null;
};

export type EffectiveUserAccessScope = {
  readonly organizationWide: boolean;
  readonly branchIds: ReadonlySet<string>;
  readonly yardIds: ReadonlySet<string>;
  readonly teamIds: ReadonlySet<string>;
  readonly authorityIds: ReadonlySet<string>;
};

export type ScopedResource = {
  readonly branchId?: string | null;
  readonly yardId?: string | null;
  readonly teamId?: string | null;
  readonly authorityId?: string | null;
};

export type PersistedUserAccessScope = {
  readonly scope_type: string;
  readonly branch_id?: string | null;
  readonly yard_id?: string | null;
  readonly team_id?: string | null;
  readonly jurisdiction_profile_id?: string | null;
  readonly yard_group_id?: string | null;
};

export interface UserAccessScopeReader {
  readEffectiveReachForTenant?(userId: string, tenantId: string): Promise<EffectiveUserAccessScope>;
  listByUserForTenant(userId: string, tenantId: string): Promise<readonly PersistedUserAccessScope[]>;
}

export async function resolveEffectiveActorAccessScope(reader: UserAccessScopeReader, actor: { readonly userId: string; readonly tenantId: string }): Promise<EffectiveUserAccessScope> {
  return reader.readEffectiveReachForTenant ? reader.readEffectiveReachForTenant(actor.userId, actor.tenantId) : resolveActorAccessScope(reader, actor);
}

export async function resolveActorAccessScope(
  reader: UserAccessScopeReader,
  actor: { readonly userId: string; readonly tenantId: string },
): Promise<EffectiveUserAccessScope> {
  return scopeFromPersistedRows(await reader.listByUserForTenant(actor.userId, actor.tenantId));
}

export function scopeFromPersistedRows(rows: readonly PersistedUserAccessScope[]): EffectiveUserAccessScope {
  return resolveUserAccessScope(
    rows.map((row) => {
      if (row.scope_type === "ORGANIZATION") return { type: "ORGANIZATION", resourceId: null };
      if (row.scope_type === "BRANCH") return { type: "BRANCH", resourceId: row.branch_id ?? null };
      if (row.scope_type === "YARD") return { type: "YARD", resourceId: row.yard_id ?? null };
      if (row.scope_type === "TEAM") return { type: "TEAM", resourceId: row.team_id ?? null };
      if (row.scope_type === "AUTHORITY") {
        return { type: "AUTHORITY", resourceId: row.jurisdiction_profile_id ?? null };
      }
      if (row.scope_type === "YARD_GROUP") {
        // A linha do grupo não vira pátio: quem dá os pátios são as linhas derivadas do leitor canônico
        // (resolveCanonicalUserAccessScopes). Aqui ela entra para `resolveUserAccessScope` não GRAVAR nada,
        // logo abaixo — o grupo cresce com pátios futuros e o recorte preciso é o da derivação.
        return { type: "YARD_GROUP", resourceId: row.yard_group_id ?? null };
      }
      throw new Error("unsupported_user_access_scope_type");
    }),
  );
}

export function resolveUserAccessScope(
  scopes: readonly UserAccessScope[],
): EffectiveUserAccessScope {
  const result = {
    organizationWide: false,
    branchIds: new Set<string>(),
    yardIds: new Set<string>(),
    teamIds: new Set<string>(),
    authorityIds: new Set<string>(),
  };

  for (const scope of scopes) {
    if (scope.type === "ORGANIZATION") {
      if (scope.resourceId !== null) throw new Error("organization_scope_must_not_have_resource");
      result.organizationWide = true;
      continue;
    }

    if (!scope.resourceId) throw new Error("operational_scope_resource_required");
    if (scope.type === "BRANCH") result.branchIds.add(scope.resourceId);
    if (scope.type === "YARD") result.yardIds.add(scope.resourceId);
    if (scope.type === "TEAM") result.teamIds.add(scope.resourceId);
    if (scope.type === "AUTHORITY") result.authorityIds.add(scope.resourceId);
  }

  return result;
}

// Falha fechada: ausência de grant não equivale a toda a organização. Quando o recurso não
// informa nenhuma dimensão, somente a concessão ORGANIZATION permite acesso.
export function canAccessScopedResource(
  scope: EffectiveUserAccessScope,
  resource: ScopedResource,
): boolean {
  if (scope.organizationWide) return true;

  const dimensions = [
    resource.branchId ? scope.branchIds.has(resource.branchId) : null,
    resource.yardId ? scope.yardIds.has(resource.yardId) : null,
    resource.teamId ? scope.teamIds.has(resource.teamId) : null,
    resource.authorityId ? scope.authorityIds.has(resource.authorityId) : null,
  ].filter((value): value is boolean => value !== null);

  return dimensions.some(Boolean);
}

// Rotas de pátio exigem o grant do pátio nominal. Grants de filial, equipe ou autoridade
// não ampliam esse recorte, mesmo quando as outras dimensões do processo coincidem.
export function canAccessRequiredYard(scope: EffectiveUserAccessScope, yardId: string | null | undefined): boolean {
  if (scope.organizationWide) return true;
  return !!yardId && scope.yardIds.has(yardId);
}

// B-GRV-USUARIO-ALVO-ESCOPO (M09-06) — predicado único ator × usuário-alvo (decisões do dono
// P-SEG-USUARIO-ALVO-LEITURA "só quem cruza com ele", P-SEG-USUARIO-ALVO-ALCANCE "mesma regra em tudo" e
// P-SEG-ESCOPO-ESCRITA-RESTRITO "só dentro do dele"). Os dois escopos chegam já canônicos (filial legada +
// pátios derivados). Só pátio ou filial em comum cruzam: equipe e autoridade, sozinhas, não contam.
function sharesYardOrBranch(left: EffectiveUserAccessScope, right: EffectiveUserAccessScope): boolean {
  for (const yardId of left.yardIds) if (right.yardIds.has(yardId)) return true;
  for (const branchId of left.branchIds) if (right.branchIds.has(branchId)) return true;
  return false;
}

// Todo pátio, filial e autoridade do escopo interno está no externo. ORGANIZATION interno só cabe em externo ORGANIZATION.
// Equipe fica fora da conta (B-USUARIOS-POR-PATIO, D-2): quem é do mesmo pátio não fica protegido por ter uma equipe
// gravada. Dar equipe continua exigindo que quem dá a tenha (`canGrantUserAccessScopes`).
export function scopeFitsWithin(inner: EffectiveUserAccessScope, outer: EffectiveUserAccessScope): boolean {
  if (outer.organizationWide) return true;
  if (inner.organizationWide) return false;
  const pairs: ReadonlyArray<readonly [ReadonlySet<string>, ReadonlySet<string>]> = [
    [inner.branchIds, outer.branchIds],
    [inner.yardIds, outer.yardIds],
    [inner.authorityIds, outer.authorityIds],
  ];
  for (const [innerIds, outerIds] of pairs) {
    for (const id of innerIds) if (!outerIds.has(id)) return false;
  }
  return true;
}

// A mesma pessoa, sem olhar maiúsculas: o identificador é UUID, e o banco o compara assim.
export function isSamePerson(left: string | undefined, right: string | undefined): boolean {
  return left !== undefined && right !== undefined && left.toLowerCase() === right.toLowerCase();
}

// Leitura: o próprio sempre vê o próprio; ator ORGANIZATION vê a organização; alvo ORGANIZATION é visível ao
// restrito que tenha ao menos um pátio ou filial; os demais exigem pátio ou filial em comum (alvo vazio não cruza).
export function canReadUserTarget(
  actorScope: EffectiveUserAccessScope,
  targetScope: EffectiveUserAccessScope,
  sameUser: boolean,
): boolean {
  if (sameUser || actorScope.organizationWide) return true;
  if (targetScope.organizationWide) return actorScope.branchIds.size > 0 || actorScope.yardIds.size > 0;
  return sharesYardOrBranch(actorScope, targetScope);
}

// Gestão: ator ORGANIZATION gere qualquer alvo, inclusive o próprio; o restrito nunca gere a si mesmo nem alvo
// ORGANIZATION, e só gere alvo visível cujo escopo inteiro cabe no dele (subconjunto vazio não autoriza: o alvo
// vazio não é visível).
export function canManageUserTarget(
  actorScope: EffectiveUserAccessScope,
  targetScope: EffectiveUserAccessScope,
  sameUser: boolean,
): boolean {
  if (actorScope.organizationWide) return true;
  if (sameUser) return false;
  if (targetScope.organizationWide) return false;
  if (!canReadUserTarget(actorScope, targetScope, sameUser)) return false;
  return scopeFitsWithin(targetScope, actorScope);
}

export type UserAccessScopeRequest = { readonly scopeType: UserAccessScopeType; readonly resourceId: string | null };

const scopeRequestKey = (entry: UserAccessScopeRequest): string => `${entry.scopeType}:${entry.resourceId?.toLowerCase() ?? ""}`;

// B-USUARIOS-POR-PATIO — manter não é dar: só conta como concessão o que a pessoa ainda não tem.
export function scopesNotHeld(requested: readonly UserAccessScopeRequest[], held: readonly UserAccessScopeRequest[]): UserAccessScopeRequest[] {
  const heldKeys = new Set(held.map(scopeRequestKey));
  return requested.filter((entry) => !heldKeys.has(scopeRequestKey(entry)));
}

// Ordem e repetição não mudam o conjunto.
export function isSameScopeSet(requested: readonly UserAccessScopeRequest[], held: readonly UserAccessScopeRequest[]): boolean {
  return scopesNotHeld(requested, held).length === 0 && scopesNotHeld(held, requested).length === 0;
}

// Concessão: o ator só concede o que ele mesmo alcança; organização inteira só a partir de ator ORGANIZATION.
export function canGrantUserAccessScopes(
  actorScope: EffectiveUserAccessScope,
  entries: readonly UserAccessScopeRequest[],
): boolean {
  if (actorScope.organizationWide) return true;
  return entries.every((entry) => {
    if (entry.scopeType === "ORGANIZATION") return false;
    if (!entry.resourceId) return false;
    if (entry.scopeType === "BRANCH") return actorScope.branchIds.has(entry.resourceId);
    if (entry.scopeType === "YARD") return actorScope.yardIds.has(entry.resourceId);
    if (entry.scopeType === "TEAM") return actorScope.teamIds.has(entry.resourceId);
    if (entry.scopeType === "AUTHORITY") return actorScope.authorityIds.has(entry.resourceId);
    // F8 — grupo: só quem vê a empresa inteira concede (o early return acima já aprovou); o restrito nunca
    // alcança o grupo inteiro, porque o grupo cresce com pátios futuros que ele ainda não alcança.
    if (entry.scopeType === "YARD_GROUP") return false;
    return false;
  });
}
