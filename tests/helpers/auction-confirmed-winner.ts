import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { scopeFromPersistedRows } from "../../src/modules/core-saas/access-scope/user-access-scope.js";

// Arranjo explicito: identidade confirmada por pessoa diferente de quem retira.
export async function seedMemoryConfirmedWinner(tenantId: string, processId: string, partyId: string) {
  const { createMemoryAuctionService, getMemoryAuctionRepositoryForTests } = await import("../../src/modules/auction/auction.service.js");
  createMemoryAuctionService();
  const repo = getMemoryAuctionRepositoryForTests();
  const state = await repo.getState(tenantId, processId);
  if (!state || !["AUCTIONED", "AUCTION_CLOSED"].includes(state.status) || !state.attempts.some(a => a.outcome === "SOLD")) return;
  await repo.recordWinnerPartyAtomic({ tenantId, processId, partyId, actorId: randomUUID(), occurredAt: new Date(), reason: "Conferencia inicial da fixture", scope: scopeFromPersistedRows([{ scope_type: "ORGANIZATION" }]) });
}

export async function seedDbConfirmedWinner(tx: Prisma.TransactionClient, tenantId: string, processId: string, partyId: string) {
  const { findActiveSale } = await import("../../src/modules/auction/auction.repository.js");
  const { writeWinnerVersionTx } = await import("../../src/modules/auction/auction-winner-version-prisma.js");
  const process = await tx.impoundProcess.findFirst({ where: { tenant_id: tenantId, id: processId }, select: { status: true } });
  if (!process || !["AUCTIONED", "AUCTION_CLOSED"].includes(process.status)) return;
  const rows = await tx.auctionAttempt.findMany({ where: { tenant_id: tenantId, process_id: processId } });
  const sale = findActiveSale(rows.map(a => ({ id: a.id, tenantId, processId, roundNumber: a.round_number, outcome: a.outcome as import("../../src/modules/auction/auction.types.js").AuctionOutcome, defaultedSaleRound: a.defaulted_sale_round ?? undefined, createdAt: a.created_at, updatedAt: a.updated_at })));
  if (!sale) return;
  const recorder = await tx.user.create({ data: { tenant_id: tenantId, name: "Conferente da fixture", email: `winner-${randomUUID()}@example.invalid`, status: "active" } });
  await writeWinnerVersionTx(tx, { tenantId, processId, partyId, actorId: recorder.id, occurredAt: new Date(), reason: "Conferencia inicial da fixture", scope: scopeFromPersistedRows([{ scope_type: "ORGANIZATION" }]) }, sale.id);
}
