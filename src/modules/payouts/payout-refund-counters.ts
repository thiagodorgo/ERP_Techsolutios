import type { Prisma } from "@prisma/client";
import { checkPayoutCounterEntryInUnit, recordPayoutCounterEntryInUnit, type PayoutCounterEntryInput } from "../financial-entries/financial-entry.service.js";
import { createFinancialUowContextForTx } from "../financial-uow/financial-uow-prisma.js";

export type PayoutCounterEntryBinding = Omit<PayoutCounterEntryInput, "tenantId" | "occurredAt">;

export type ResolvePayoutCounterEntries = (tx: Prisma.TransactionClient, input: {
  tenantId: string;
  refundId: string;
}) => Promise<readonly PayoutCounterEntryBinding[]>;

export async function recordPayoutRefundCounters(
  tx: Prisma.TransactionClient,
  tenantId: string,
  occurredAt: Date,
  bindings: readonly PayoutCounterEntryBinding[],
): Promise<void> {
  const finance = createFinancialUowContextForTx(tx, tenantId);
  for (const binding of bindings) {
    await recordPayoutCounterEntryInUnit(finance, { ...binding, tenantId, occurredAt });
  }
}

export async function checkPayoutRefundCounters(
  tx: Prisma.TransactionClient,
  tenantId: string,
  occurredAt: Date,
  bindings: readonly PayoutCounterEntryBinding[],
): Promise<void> {
  const finance = createFinancialUowContextForTx(tx, tenantId);
  for (const binding of bindings) {
    await checkPayoutCounterEntryInUnit(finance, { ...binding, tenantId, occurredAt });
  }
}
