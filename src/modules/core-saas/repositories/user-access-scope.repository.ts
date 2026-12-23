import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../../database/rls.js";
import { readEffectiveReachInTx } from "../access-scope/effective-reach.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class UserAccessScopeRepository {
  constructor(private readonly client: PrismaExecutor) {}

  listByUserForTenant(userId: string, tenantId: string) {
    return this.client.userAccessScope.findMany({
      where: { tenant_id: tenantId, user_id: userId },
      orderBy: [{ scope_type: "asc" }, { created_at: "asc" }],
    });
  }

  findByIdForTenant(id: string, tenantId: string) {
    return this.client.userAccessScope.findFirst({
      where: { id, tenant_id: tenantId },
    });
  }
}

export class RlsUserAccessScopeRepository {
  constructor(private readonly client: PrismaClient) {}

  listByUserForTenant(userId: string, tenantId: string) {
    return withTenantRls(this.client, tenantId, (tx) => resolveCanonicalUserAccessScopes(tx, userId, tenantId));
  }

  // B-DEPLOY-ACESSOS-INICIAIS (F6) — o alcance EFETIVO (com a regra do administrador), numa transação só.
  readEffectiveReachForTenant(userId: string, tenantId: string) {
    return withTenantRls(this.client, tenantId, (tx) => readEffectiveReachInTx(tx, { tenantId, userId }));
  }
}

// B-LEG-M09-03a-v (Q-VOLTA-01 = A) — corpo do leitor canônico extraído VERBATIM do wrapper para ser
// usado dentro de uma transação já aberta (sem abrir outra). Uma implementação só da herança:
// filial legada (User.branch_id quando não há concessão persistida) + pátios derivados de toda BRANCH.
export async function resolveCanonicalUserAccessScopes(
  tx: Prisma.TransactionClient,
  userId: string,
  tenantId: string,
) {
  const persistedScopes = await new UserAccessScopeRepository(tx).listByUserForTenant(
    userId,
    tenantId,
  );
  const legacyUser =
    persistedScopes.length === 0
      ? await tx.user.findFirst({
          where: { id: userId, tenant_id: tenantId },
          select: { branch_id: true },
        })
      : null;
  const scopes =
    persistedScopes.length === 0 && legacyUser?.branch_id
      ? [
          {
            id: `legacy-branch:${legacyUser.branch_id}`,
            tenant_id: tenantId,
            user_id: userId,
            scope_type: "BRANCH" as const,
            branch_id: legacyUser.branch_id,
            yard_id: null,
            team_id: null,
            jurisdiction_profile_id: null,
            created_by: userId,
            updated_by: userId,
            created_at: new Date(0),
            updated_at: new Date(0),
          },
        ]
      : persistedScopes;
  const branchIds = scopes.flatMap((scope) =>
    scope.scope_type === "BRANCH" && scope.branch_id ? [scope.branch_id] : [],
  );

  if (branchIds.length === 0) return scopes;

  // A filial legada e uma unidade operacional dentro do tenant. Materializar seus patios
  // descendentes preserva o recorte velho tambem em recursos que armazenam apenas yard_id.
  const yards = await tx.yard.findMany({
    where: { tenant_id: tenantId, branch_id: { in: branchIds } },
    select: { id: true },
  });

  return [
    ...scopes,
    ...yards.map((yard) => ({
      id: `derived-yard:${yard.id}`,
      tenant_id: tenantId,
      user_id: userId,
      scope_type: "YARD",
      branch_id: null,
      yard_id: yard.id,
      team_id: null,
      jurisdiction_profile_id: null,
      created_at: new Date(0),
      updated_at: new Date(0),
    })),
  ];
}

// Alguma linha gravada em `user_access_scopes`. A filial antiga do cadastro, que o leitor acima acrescenta quando não há
// linha nenhuma, não conta: ela é herança do sistema antigo, e não uma restrição que alguém tenha escolhido.
export function hasRecordedAccessScope(scopes: ReadonlyArray<{ readonly id: string }>): boolean {
  return scopes.length > 0 && !scopes.some((scope) => scope.id.startsWith("legacy-branch:"));
}

export async function isOrganizationAdministratorInTx(tx: Prisma.TransactionClient, userId: string, tenantId: string): Promise<boolean> {
  const assignments = await tx.userRoleAssignment.count({
    where: { tenant_id: tenantId, user_id: userId, role: { key: "tenant_admin" } },
  });
  return assignments > 0;
}
