import type { Prisma, PrismaClient } from "@prisma/client";

import { prisma } from "../../../database/prisma.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class UserAccessScopeRepository {
  constructor(private readonly client: PrismaExecutor = prisma) {}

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
