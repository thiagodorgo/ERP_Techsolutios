import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { readFleetCostFinanceInTx } from "../fleet-finance/fleet-cost-unit.js";
import { PrismaProfessionalStatementRepository } from "../professional-statements/professional-statement-prisma.repository.js";
import { ProfessionalStatementService } from "../professional-statements/professional-statement.service.js";
import { PrismaFineRepository } from "./fine-prisma.repository.js";
import { createFineStatementEffects, type FineCostContext, type FineCostUnit } from "./fine.service.js";
import type { FineActorContext } from "./fine.types.js";

class PrismaFineCostUnit implements FineCostUnit {
  constructor(private readonly prisma: PrismaClient) {}

  run<T>(actor: FineActorContext, fineIds: readonly string[], work: (unit: FineCostContext) => Promise<T>): Promise<T> {
    return withTenantRls(this.prisma, actor.tenantId, async (tx) => {
      const { finance, scope } = await readFleetCostFinanceInTx(tx, this.prisma, actor);
      for (const fineId of [...fineIds].sort()) {
        await tx.$queryRaw`SELECT id FROM fines WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${fineId}::uuid FOR NO KEY UPDATE`;
      }
      const statements = new ProfessionalStatementService(new PrismaProfessionalStatementRepository(tx), async (tenantId, id) => {
        const profile = await tx.operatorProfile.findFirst({
          where: { tenant_id: tenantId, id },
          select: { user_id: true, full_name: true },
        });
        return profile ? { userId: profile.user_id, fullName: profile.full_name ?? undefined } : undefined;
      });
      return work({
        fines: new PrismaFineRepository(tx),
        finance,
        scope,
        statementEffects: createFineStatementEffects(async () => statements),
      });
    });
  }
}

export async function createPrismaFineCostUnit(): Promise<FineCostUnit> {
  const { prisma } = await import("../../database/prisma.js");
  return new PrismaFineCostUnit(prisma);
}
