import type { Prisma } from "@prisma/client";
import { env } from "../../config/env.js";
import { auctionDateIsPast, auctionReadiness, auctionReferenceInstant, type AuctionNoticeTermCandidate } from "./auction.eligibility.js";
import { AuctionLotsNotEligibleError } from "./auction.types.js";
import { readRecyclingFactsTx } from "./auction.recycling-term.js";

// Reusa a régua legal, inclusive o maior prazo do perfil e o piso contado da entrada.
// Vendas passadas continuam possíveis; o prazo é medido no dia do leilão.
// recordingSale: o arremate já aconteceu. Só recusa com AR registrado que PROVE o prazo descumprido; a falta de AR no
// cadastro (veículo vindo do sistema antigo, no meio do leilão) não impede registrar o fato. A entrada no lote e a
// mudança de data seguem recusando também por falta de aviso.
export function auctionDateReasons(candidate: AuctionNoticeTermCandidate, auctionOn: string, timezone: string, now = new Date(), recordingSale = true): string[] {
  if (recordingSale && !candidate.ownerArAt) return [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(auctionOn) || !Number.isFinite(Date.parse(auctionOn))) return ["deadline_not_reached"];
  if (!Number.isFinite(candidate.auctionEligibleDay)) return ["deadline_not_reached"];
  const reasons = auctionReadiness({ ...candidate, restrictionAlerts: [] }, {
    now: auctionReferenceInstant(auctionOn, now, timezone),
    auctionOn, timezone, fromEntryEnabled: env.AUCTION_TERM_FROM_ENTRY_ENABLED,
  }).reasons;
  if (!recordingSale && auctionDateIsPast(auctionOn, now, timezone)) reasons.unshift("event_date_in_past");
  return reasons;
}

export function refuseAuctionDate(items: readonly { process_id: string; plate?: string | null; reasons: readonly string[] }[]): void {
  if (items.length) throw new AuctionLotsNotEligibleError(items, 409, "AUCTION_CONFLICT", "auction_date_not_eligible",
    `A data não atende ao prazo legal dos veículos: ${items.map((item) => item.plate ?? "veículo sem placa").join(", ")}. Corrija a data do leilão.`);
}

// O chamador já detém a trava do processo. Nenhuma leitura sai da transação.
export async function checkAuctionDateTx(tx: Prisma.TransactionClient, tenantId: string, processId: string, auctionOn: string, recordingSale = true) {
  const [rows, facts] = await Promise.all([
    tx.$queryRaw<Array<{ plate: string | null; eligible_days: number | null; timezone: string | null }>>`
      SELECT p.vehicle_plate AS plate, p.regime_auction_eligible_day AS eligible_days, y.timezone
      FROM impound_processes p LEFT JOIN yards y ON y.tenant_id = p.tenant_id AND y.id = p.yard_id
      WHERE p.tenant_id = ${tenantId}::uuid AND p.id = ${processId}::uuid`,
    readRecyclingFactsTx(tx, tenantId, processId),
  ]);
  return { process_id: processId, plate: rows[0]?.plate ?? null, reasons: auctionDateReasons({
    enteredAt: facts.enteredAt, ownerArAt: facts.ownerArAt ?? undefined,
    registeredNotice: facts.registeredNotice,
    auctionEligibleDay: rows[0]?.eligible_days ?? Number.NaN,
  }, auctionOn, rows[0]?.timezone ?? "America/Sao_Paulo", new Date(), recordingSale) };
}
