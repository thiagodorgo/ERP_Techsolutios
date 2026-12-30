import type { Prisma, PrismaClient } from "@prisma/client";

import { PrismaChargeRepository } from "./charge-prisma.repository.js";
import { summarizeOpenCharges } from "./charge.repository.js";
import { ChargeService } from "./charge.service.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

type LockedChargeReader = Pick<ChargeService, "getReleaseChargeState" | "getCascadeExpenseClaim" | "getPublicSummary">;

const NO_TARIFF = async () => undefined;

export function createLockedChargeReader(tx: PrismaExecutor): LockedChargeReader {
  return new ChargeService(new PrismaChargeRepository(tx), NO_TARIFF);
}

export async function readChargeBalanceInUnit(tx: PrismaExecutor, tenantId: string, processId: string) {
  const book = await new PrismaChargeRepository(tx).listCharges({ tenantId, processId });
  return { ...summarizeOpenCharges(book), dailyCount: book.filter((line) => line.kind === "DAILY").length };
}
