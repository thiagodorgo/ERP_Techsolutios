import { env } from "../../config/env.js";
import type { FinancialYardAccess } from "../financial-entries/financial-entry.repository.js";
import { financialYardSlice } from "../financial-entries/financial-yard-scope.js";
import { InMemoryFinancialSummaryRepository, type FinancialSummaryRepository } from "./financial-summary.repository.js";
import type { FinancialSummary, FinancialSummaryActorContext } from "./financial-summary.types.js";

export class FinancialSummaryService {
  constructor(private readonly repository: FinancialSummaryRepository, private readonly yardAccess?: FinancialYardAccess) {}

  // "now" fixado UMA vez aqui → todas as janelas (vencido/competência corrente/fluxo) usam a mesma referência.
  async getSummary(actor: FinancialSummaryActorContext): Promise<FinancialSummary> {
    const scope = await this.yardAccess?.resolveScope(actor);
    const reach = scope === undefined ? undefined : await this.yardAccess?.accountReach(actor);
    return this.repository.getSummary({
      tenantId: actor.tenantId,
      now: new Date(),
      ...financialYardSlice(scope),
      ...(reach === undefined ? {} : { reach }),
    });
  }
}

const memoryRepository = new InMemoryFinancialSummaryRepository();
let defaultServicePromise: Promise<FinancialSummaryService> | undefined;

export function createMemoryFinancialSummaryService(): FinancialSummaryService {
  return new FinancialSummaryService(memoryRepository);
}

export async function createDefaultFinancialSummaryService(): Promise<FinancialSummaryService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryFinancialSummaryService();
  }
  defaultServicePromise ??= createPrismaFinancialSummaryService();
  return defaultServicePromise;
}

// O InMemory é STATELESS (lê os singletons dos módulos, resetados pelos próprios resets financeiros) — só o
// cache do service Prisma precisa ser limpo aqui.
export function resetFinancialSummaryRuntimeForTests(): void {
  defaultServicePromise = undefined;
}

async function createPrismaFinancialSummaryService(): Promise<FinancialSummaryService> {
  const [{ createPrismaFinancialSummaryRepository }, { RlsPrismaFinancialYardAccess }, { prisma }] = await Promise.all([
    import("./financial-summary-prisma.repository.js"),
    import("../financial-entries/financial-entry-prisma.repository.js"),
    import("../../database/prisma.js"),
  ]);
  return new FinancialSummaryService(await createPrismaFinancialSummaryRepository(), new RlsPrismaFinancialYardAccess(prisma));
}
