import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../../database/rls.js";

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
    return withTenantRls(this.client, tenantId, async (tx) => {
      const scopes = await new UserAccessScopeRepository(tx).listByUserForTenant(userId, tenantId);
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
    });
  }
}
