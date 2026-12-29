export * from "./payout-allocation.repository.js";
export * from "./payout-allocation-prisma.repository.js";
export * from "./payout.repository.js";
export * from "./payout-prisma.repository.js";
export * from "./payout.service.js";
export * from "./payout.types.js";

import type { PrismaClient } from "@prisma/client";
import { env } from "../../config/env.js";
import { createDefaultUserAccessScopeStore } from "../core-saas/services/user-access-scope.service.js";
import { InMemoryPayoutRepository } from "./payout.repository.js";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import { RlsPrismaPayoutRepository } from "./payout-prisma.repository.js";
import { PayoutService } from "./payout.service.js";

export function createPrismaPayoutService(prisma: PrismaClient): PayoutService {
  return new PayoutService(new RlsPrismaPayoutRepository(prisma), () => new Date(), new RlsUserAccessScopeRepository(prisma));
}

const memoryPayoutRepository = new InMemoryPayoutRepository();

export async function createMemoryPayoutService(): Promise<PayoutService> {
  const scopes = await createDefaultUserAccessScopeStore();
  return new PayoutService(memoryPayoutRepository, () => new Date(), scopes);
}

export async function createDefaultPayoutService(): Promise<PayoutService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return createMemoryPayoutService();
  const { prisma } = await import("../../database/prisma.js");
  return createPrismaPayoutService(prisma);
}
