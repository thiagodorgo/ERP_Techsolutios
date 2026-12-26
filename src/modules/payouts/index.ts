export * from "./payout.repository.js";
export * from "./payout-prisma.repository.js";
export * from "./payout.service.js";
export * from "./payout.types.js";

import type { PrismaClient } from "@prisma/client";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import { RlsPrismaPayoutRepository } from "./payout-prisma.repository.js";
import { PayoutService } from "./payout.service.js";

export function createPrismaPayoutService(prisma: PrismaClient): PayoutService {
  return new PayoutService(new RlsPrismaPayoutRepository(prisma), () => new Date(), new RlsUserAccessScopeRepository(prisma));
}
