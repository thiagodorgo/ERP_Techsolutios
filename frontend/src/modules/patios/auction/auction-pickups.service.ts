import { isMockMode } from "../../../config/env";
import { apiRequest } from "../../../services/api/client";
import { downloadReportFile, saveReportFile } from "../../process-reports/process-reports.service";
import { adaptAuctionPickupPage, buildPickupSearch, monthDays, NO_PICKUP_FILTERS } from "./auction-pickups.adapter";
import type { AuctionPickupCounts, AuctionPickupFilters, AuctionPickupPage, AuctionPickupQuery } from "./auction-pickups.types";
import type { AuctionApiContext } from "./auction.types";

// B-LEG-M06-06 (06c) — GET /auction-pickups (impound:read + screen:patios.auctions): os veículos já retirados pelo
// arrematante, paginados NO SERVIDOR. Modo de demonstração → vazio honesto (D-007); erro propaga (o hook classifica).
export const AUCTION_PICKUPS_PAGE_SIZE = 20;

export async function listAuctionPickups(context: AuctionApiContext, query: AuctionPickupQuery, pageSize = AUCTION_PICKUPS_PAGE_SIZE): Promise<AuctionPickupPage> {
  if (isMockMode()) return { items: [], total: 0, totalSold: null };
  return adaptAuctionPickupPage(await apiRequest<unknown>(`/auction-pickups?${buildPickupSearch(query, pageSize)}`, context));
}

/** Os recortes dos blocos: o bloco conta e filtra pelo MESMO recorte, então o número é sempre o da lista que ele abre. */
export function pickupBlockFilters(today: string): Readonly<Record<keyof AuctionPickupCounts, AuctionPickupFilters>> {
  return {
    all: NO_PICKUP_FILTERS,
    thisMonth: { ...NO_PICKUP_FILTERS, ...monthDays(today, 0) },
    lastMonth: { ...NO_PICKUP_FILTERS, ...monthDays(today, -1) },
    withoutInvoice: { ...NO_PICKUP_FILTERS, withoutInvoice: true },
  };
}

// O servidor ainda não tem um resumo de retirados: cada bloco pede o total do seu recorte (uma linha por página).
// Um bloco que falha fica sem número e não derruba os outros.
export async function countAuctionPickups(context: AuctionApiContext, today: string, source?: AuctionPickupQuery["source"]): Promise<AuctionPickupCounts> {
  const blocks = pickupBlockFilters(today);
  const count = async (filters: AuctionPickupFilters): Promise<number | null> => {
    try {
      return (await listAuctionPickups(context, { filters, page: 1, sort: "released_at", dir: "desc", source }, 1)).total;
    } catch {
      return null;
    }
  };
  const [all, thisMonth, lastMonth, withoutInvoice] = await Promise.all([count(blocks.all), count(blocks.thisMonth), count(blocks.lastMonth), count(blocks.withoutInvoice)]);
  return { all, thisMonth, lastMonth, withoutInvoice };
}

/** Exporta o MESMO recorte da lista (todas as páginas); o servidor decide o que o perfil pode levar no arquivo. */
export async function exportAuctionPickups(query: AuctionPickupQuery, format: "csv" | "xlsx"): Promise<void> {
  const search = new URLSearchParams(buildPickupSearch(query, AUCTION_PICKUPS_PAGE_SIZE));
  search.delete("limit");
  search.delete("offset");
  search.set("format", format);
  const file = await downloadReportFile(`/auction-pickups/export?${search.toString()}`, (jobId) => `/auction-pickups/exports/${encodeURIComponent(jobId)}`, `retiradas.${format}`);
  saveReportFile(file);
}
