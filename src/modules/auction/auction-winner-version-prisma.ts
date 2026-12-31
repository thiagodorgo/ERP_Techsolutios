import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { PrismaPartyRepository } from "../parties/party-prisma.repository.js";
import { PrismaProcessPartyRoleRepository } from "../parties/process-party-prisma.repository.js";
import { buildPartySnapshot } from "../parties/process-party.service.js";
import { assertPickupCollectorDocument, assertPickupParty } from "./auction.repository.js";
import { assertWinnerCorrectionReason, type AuctionWinnerVersion, type RecordAuctionWinnerInput, type RecordAuctionWinnerResult } from "./auction-winner-version.js";

type Row = { id: string; tenant_id: string; process_id: string; sale_id: string; party_id: string; role_id: string; previous_id: string | null; reason: string | null; recorded_by: string; recorded_at: Date };
function map(row: Row): AuctionWinnerVersion {
  return { id: row.id, tenantId: row.tenant_id, processId: row.process_id, saleId: row.sale_id, partyId: row.party_id, roleId: row.role_id, previousId: row.previous_id, reason: row.reason, recordedBy: row.recorded_by, recordedAt: row.recorded_at };
}

export async function currentWinnerTx(tx: Prisma.TransactionClient, tenantId: string, processId: string, saleId: string): Promise<AuctionWinnerVersion | undefined> {
  const rows = await tx.$queryRaw<Row[]>`
    SELECT w.* FROM auction_sale_winner_versions w
     WHERE w.tenant_id=${tenantId}::uuid AND w.process_id=${processId}::uuid AND w.sale_id=${saleId}::uuid
       AND NOT EXISTS (SELECT 1 FROM auction_sale_winner_versions n WHERE n.tenant_id=w.tenant_id AND n.previous_id=w.id)
  `;
  return rows[0] ? map(rows[0]) : undefined;
}

// O chamador já travou o processo e rederivou o alcance na mesma transação RLS.
export async function writeWinnerVersionTx(tx: Prisma.TransactionClient, input: RecordAuctionWinnerInput, saleId: string): Promise<RecordAuctionWinnerResult> {
  await tx.$queryRaw`SELECT id FROM parties WHERE tenant_id=${input.tenantId}::uuid AND id=${input.partyId}::uuid FOR SHARE`;
  const party = assertPickupParty(await new PrismaPartyRepository(tx).findById(input.tenantId, input.partyId));
  assertPickupCollectorDocument(party);
  const current = await currentWinnerTx(tx, input.tenantId, input.processId, saleId);
  if (current?.partyId === input.partyId && current.recordedBy === input.actorId) return { winner: current, created: false };
  const roles = new PrismaProcessPartyRoleRepository(tx);
  const active = await roles.findActiveByRole(input.tenantId, input.processId, "AUCTION_WINNER");
  assertWinnerCorrectionReason(current, input, active.some((role) => role.partyId !== input.partyId));
  for (const role of active) await roles.end(input.tenantId, role.id, input.actorId);
  const role = await roles.create({ tenantId: input.tenantId, processId: input.processId, partyId: party.id, role: "AUCTION_WINNER", snapshot: buildPartySnapshot(party, { recordedAt: input.occurredAt }), source: "AUCTION_WINNER_CORRECTION", actorId: input.actorId });
  const id = randomUUID(), previousId = current?.id ?? null;
  const rows = await tx.$queryRaw<Row[]>`
    INSERT INTO auction_sale_winner_versions (id,tenant_id,process_id,sale_id,party_id,role_id,previous_id,reason,recorded_by,recorded_at)
    VALUES (${id}::uuid,${input.tenantId}::uuid,${input.processId}::uuid,${saleId}::uuid,${party.id}::uuid,${role.id}::uuid,
            ${previousId}::uuid,${input.reason},${input.actorId}::uuid,${input.occurredAt}) RETURNING *
  `;
  await tx.auditLog.create({ data: { tenant_id: input.tenantId, actor_user_id: input.actorId, action: "auction.winner.recorded", entity: "auction_sale_winner_version", entity_id: id, metadata: { processId: input.processId, saleId, previousId, reason: input.reason, recordedAt: input.occurredAt.toISOString() } } });
  return { winner: map(rows[0]), created: true };
}
