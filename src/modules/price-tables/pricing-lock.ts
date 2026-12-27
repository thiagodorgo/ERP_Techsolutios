import type { Prisma } from "@prisma/client";
import { acquireScopedTransactionLock } from "../../database/financial-period-lock.js";

// A conferência relê o preço sob a trava compartilhada. Escritores tomam a
// mesma chave em modo exclusivo, dentro da transação e antes do INSERT/UPDATE.
export function acquirePricingLock(
  tx: Prisma.TransactionClient,
  tenantId: string,
  mode: "shared" | "exclusive",
): Promise<void> {
  const key = `pricing:tables-and-tariffs:${tenantId.toLowerCase()}`;
  return acquireScopedTransactionLock(tx, key, mode);
}
