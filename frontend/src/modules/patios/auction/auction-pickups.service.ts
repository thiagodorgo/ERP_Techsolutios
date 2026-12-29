import { isMockMode } from "../../../config/env";
import { apiBlobRequest, apiRequest } from "../../../services/api/client";
import { adaptAuctionPickupPage, adaptLegacyAuctionPickupPage, buildPickupSearch, monthDays, NO_PICKUP_FILTERS } from "./auction-pickups.adapter";
import type { AuctionPickupCounts, AuctionPickupFilters, AuctionPickupPage, AuctionPickupQuery, LegacyAuctionPickupPage } from "./auction-pickups.types";
import { downloadReportFile, saveReportFile } from "../../process-reports/process-reports.service";
import type { AuctionApiContext } from "./auction.types";

// B-LEG-M06-06 (06c) — GET /auction-pickups (impound:read + screen:patios.auctions): os veículos já retirados pelo
// arrematante, paginados NO SERVIDOR. Modo de demonstração → vazio honesto (D-007); erro propaga (o hook classifica).
export const AUCTION_PICKUPS_PAGE_SIZE = 20;

export async function listAuctionPickups(context: AuctionApiContext, query: AuctionPickupQuery, pageSize = AUCTION_PICKUPS_PAGE_SIZE): Promise<AuctionPickupPage> {
  if (isMockMode()) return { items: [], total: 0, totalSold: null };
  return adaptAuctionPickupPage(await apiRequest<unknown>(`/auction-pickups?${buildPickupSearch(query, pageSize)}`, context));
}

type AuctionPickupExportContext = AuctionApiContext & { readonly authScope: object; readonly signal?: AbortSignal };
type AuctionPickupExportOptions = { readonly format: "csv" | "xlsx" | "pdf"; readonly showChassis?: boolean; readonly source?: "current" | "legacy" };
type AuctionPickupExportState =
  | { readonly status: "queued" | "failed" }
  | { readonly status: "ready"; readonly file: { readonly blob: Blob; readonly fileName: string } };

const PICKUP_EXPORT_EXTENSIONS: ReadonlyMap<string, string> = new Map([
  ["text/csv", "csv"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"],
  ["application/pdf", "pdf"],
]);

// A tela mantém o mesmo authScope ao agendar e consultar, e cancela o sinal ao trocar de organização.
export async function requestAuctionPickupExport(
  context: AuctionPickupExportContext,
  query: AuctionPickupQuery,
  options: AuctionPickupExportOptions,
): Promise<string> {
  const search = new URLSearchParams(buildPickupSearch(query, AUCTION_PICKUPS_PAGE_SIZE));
  search.delete("limit");
  search.delete("offset");
  if (options.source) search.set("source", options.source);
  search.set("format", options.format);
  if (options.format === "pdf" && options.showChassis !== undefined) {
    search.set("show_chassis", String(options.showChassis));
  }
  const result = await apiRequest<{ data?: { status?: unknown; export_job_id?: unknown } }>(
    `/auction-pickups/export?${search}`,
    context,
  );
  const jobId = result?.data?.export_job_id;
  if (result?.data?.status !== "queued" || typeof jobId !== "string" || jobId.trim() === "") {
    throw new Error("Resposta inesperada da exportação de retirados.");
  }
  return jobId;
}

export async function getAuctionPickupExport(
  context: AuctionPickupExportContext,
  jobId: string,
): Promise<AuctionPickupExportState> {
  const { blob, fileName, contentType } = await apiBlobRequest(
    `/auction-pickups/exports/${encodeURIComponent(jobId)}`,
    context,
  );
  const mediaType = contentType?.split(";", 1)[0]?.trim().toLowerCase();
  if (mediaType === "application/json") {
    const result = JSON.parse(await blob.text()) as { data?: { status?: unknown } } | null;
    const status = result?.data?.status;
    if (status === "queued" || status === "failed") return { status };
  }
  const extension = PICKUP_EXPORT_EXTENSIONS.get(mediaType ?? "");
  if (extension) {
    return { status: "ready", file: { blob, fileName: fileName ?? `retirados-leilao.${extension}` } };
  }
  throw new Error("Resposta inesperada da exportação de retirados.");
}

export async function listLegacyAuctionPickups(
  context: AuctionApiContext,
  query: AuctionPickupQuery,
  pageSize = AUCTION_PICKUPS_PAGE_SIZE,
): Promise<LegacyAuctionPickupPage> {
  if (isMockMode()) return { items: [], total: 0, totalSold: null };
  const search = new URLSearchParams(buildPickupSearch(query, pageSize));
  search.set("source", "legacy");
  return adaptLegacyAuctionPickupPage(await apiRequest<unknown>(`/auction-pickups?${search}`, context));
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
