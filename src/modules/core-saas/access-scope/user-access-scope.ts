export const USER_ACCESS_SCOPE_TYPES = [
  "ORGANIZATION",
  "BRANCH",
  "YARD",
  "TEAM",
  "AUTHORITY",
] as const;

export type UserAccessScopeType = (typeof USER_ACCESS_SCOPE_TYPES)[number];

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
};

export interface UserAccessScopeReader {
  listByUserForTenant(userId: string, tenantId: string): Promise<readonly PersistedUserAccessScope[]>;
}

export async function resolveActorAccessScope(
  reader: UserAccessScopeReader,
  actor: { readonly userId: string; readonly tenantId: string },
): Promise<EffectiveUserAccessScope> {
  const rows = await reader.listByUserForTenant(actor.userId, actor.tenantId);
  return resolveUserAccessScope(
    rows.map((row) => {
      if (row.scope_type === "ORGANIZATION") return { type: "ORGANIZATION", resourceId: null };
      if (row.scope_type === "BRANCH") return { type: "BRANCH", resourceId: row.branch_id ?? null };
      if (row.scope_type === "YARD") return { type: "YARD", resourceId: row.yard_id ?? null };
      if (row.scope_type === "TEAM") return { type: "TEAM", resourceId: row.team_id ?? null };
      if (row.scope_type === "AUTHORITY") {
        return { type: "AUTHORITY", resourceId: row.jurisdiction_profile_id ?? null };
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
  if (!yardId) return false;
  return scope.organizationWide || scope.yardIds.has(yardId);
}
