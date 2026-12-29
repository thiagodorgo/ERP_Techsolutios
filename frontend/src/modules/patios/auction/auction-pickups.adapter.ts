import { formatMoney } from "../charges/charges.adapter";
import type {
  AuctionPickupAmount,
  AuctionPickupFilters,
  AuctionPickupPage,
  AuctionPickupQuery,
  AuctionPickupReleaseTerm,
  AuctionPickupRow,
  AuctionPickupSortKey,
  LegacyAuctionPickupPage,
} from "./auction-pickups.types";

// B-LEG-M06-06 (06c) — funções PURAS da aba "Retirados": leitura da resposta do servidor, filtros no endereço da
// página (voltar do dossiê não perde o recorte) e os períodos dos blocos.

export const NO_PICKUP_FILTERS: AuctionPickupFilters = { from: "", to: "", plate: "", invoice: "", yardId: "", branchId: "", withoutInvoice: false };

const SORT_KEYS: readonly AuctionPickupSortKey[] = ["released_at", "entered_at", "plate"];
export const TRANSPORT_LABELS: Readonly<Record<string, string>> = { DRIVEN: "Rodando", TOWED: "Rebocado", CARRIER: "Em caminhão ou cegonha" };

type Json = Readonly<Record<string, unknown>>;
const asRecord = (value: unknown): Json | null => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null);
const asText = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

// O valor só aparece quando o servidor diz, com todas as letras, que não está restrito. Restrito nunca vira zero.
function adaptAmount(value: unknown, restricted: boolean, currency: string): AuctionPickupAmount {
  if (restricted) return { kind: "restricted" };
  const text = formatMoney(asText(value), currency);
  return text === "—" ? { kind: "missing" } : { kind: "value", text };
}

// O total é sempre o do servidor: a tela nunca soma as linhas. Sem permissão ou sem valor, não há indicador.
function adaptTotalSold(value: unknown, restricted: boolean): string | null {
  const amount = adaptAmount(value, restricted, "BRL");
  return amount.kind === "value" ? amount.text : null;
}

function adaptReleaseTerm(value: unknown, processId: string): AuctionPickupReleaseTerm | null {
  const term = asRecord(value);
  if (term?.available !== true) return null;
  const documentId = asText(term.document_id);
  const issuedAt = asText(term.issued_at);
  const version = term.version;
  return documentId && issuedAt && typeof version === "number" && Number.isSafeInteger(version) && version > 0
    ? { kind: "release", processId, documentId, version, issuedAt }
    : null;
}

function adaptRow(item: Json, id: string, restricted: boolean): Omit<AuctionPickupRow, "processId" | "releaseTerm"> {
  const invoice = asRecord(item.dfe);
  const vehicle = [asText(item.vehicle_brand), asText(item.vehicle_model), asText(item.vehicle_color)].filter(Boolean).join(" ");
  return {
    id,
    plate: asText(item.plate),
    sealNumber: asText(item.seal),
    vehicleLabel: vehicle || "Sem dados do veículo",
    collectorName: asText(item.collector_name),
    lotNumber: asText(item.lot_number),
    yardName: asText(item.yard_name),
    branchName: asText(item.branch_name),
    enteredAt: asText(item.entered_at),
    releasedAt: asText(item.released_at),
    transportLabel: TRANSPORT_LABELS[asText(asRecord(item.transport)?.modality) ?? ""] ?? null,
    invoice: invoice ? { number: asText(invoice.number), issuedAt: asText(invoice.issued_at), cancelled: invoice.status === "CANCELLED" } : null,
    amount: adaptAmount(item.sold_amount, restricted, asText(item.currency) ?? "BRL"),
  };
}

export function adaptAuctionPickupPage(response: unknown): AuctionPickupPage {
  return adaptPickupPage(response, (item, id, restricted) => {
    const processId = asText(item.process_id);
    if (!processId && item.source !== "legacy") return null;
    return {
      ...adaptRow(item, id, restricted),
      processId,
      releaseTerm: processId ? adaptReleaseTerm(item.release_term, processId) : null,
    };
  });
}

export function adaptLegacyAuctionPickupPage(response: unknown): LegacyAuctionPickupPage {
  return adaptPickupPage(response, (item, id, restricted) => item.source === "legacy" ? {
    ...adaptRow(item, id, restricted),
    processId: asText(item.process_id),
    releaseTerm: null,
    buyer: asText(item.buyer),
    amountPendingReview: item.amount_pending_review === true,
  } : null);
}

function adaptPickupPage<Row>(response: unknown, adaptItem: (item: Json, id: string, restricted: boolean) => Row | null) {
  const envelope = asRecord(response);
  const payload = asRecord(envelope?.data) ?? envelope;
  if (!payload || !Array.isArray(payload.items) || typeof payload.total !== "number") throw new Error("Resposta inesperada da lista de retirados.");
  const restricted = payload.money_restricted !== false;
  return {
    items: payload.items.flatMap((raw) => {
      const item = asRecord(raw);
      const id = asText(item?.id);
      if (!item || !id) return [];
      const row = adaptItem(item, id, restricted);
      return row === null ? [] : [row];
    }),
    total: payload.total,
    totalSold: adaptTotalSold(payload.total_sold_amount, restricted),
  };
}

// ── Datas ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export function isDay(value: string): boolean {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  return Boolean(date && !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value);
}

export function nextDay(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

/** Primeiro e último dia do mês de `today`, deslocado `offset` meses. */
export function monthDays(today: string, offset: number): { readonly from: string; readonly to: string } {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7)) - 1 + offset;
  const day = (date: number) => new Date(date).toISOString().slice(0, 10);
  return { from: day(Date.UTC(year, month, 1)), to: day(Date.UTC(year, month + 1, 0)) };
}

export function normalizePlate(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** Dias inteiros no pátio, da entrada à retirada. */
export function daysInYard(row: Pick<AuctionPickupRow, "enteredAt" | "releasedAt">): number | null {
  if (!row.enteredAt || !row.releasedAt) return null;
  const days = Math.floor((Date.parse(row.releasedAt) - Date.parse(row.enteredAt)) / 86_400_000);
  return Number.isFinite(days) && days >= 0 ? days : null;
}

// ── Filtros: conferência, endereço da página e chamada ──────────────────────────────────────────────────────────────

export type PickupFilterErrors = { readonly from?: string; readonly to?: string; readonly plate?: string };

export function validatePickupFilters(filters: AuctionPickupFilters): PickupFilterErrors {
  const errors: { from?: string; to?: string; plate?: string } = {};
  if (filters.from && !filters.to) errors.to = "Informe também a data final.";
  if (filters.to && !filters.from) errors.from = "Informe também a data inicial.";
  if (filters.from && filters.to && filters.from > filters.to) errors.to = "A data final é anterior à inicial.";
  if (filters.plate && normalizePlate(filters.plate).length !== 7) errors.plate = "Digite a placa completa, com 7 caracteres.";
  return errors;
}

const PARAM = { from: "ret_de", to: "ret_ate", plate: "ret_placa", invoice: "ret_nota", yardId: "ret_patio", branchId: "ret_filial" } as const;
const PARAM_WITHOUT_INVOICE = "ret_sem_nota";
const PARAM_PAGE = "ret_pagina";
const PARAM_SORT = "ret_ordem";
const PARAM_SOURCE = "ret_origem";

export function readPickupQuery(params: URLSearchParams): AuctionPickupQuery {
  const read = (key: keyof typeof PARAM) => params.get(PARAM[key])?.trim() ?? "";
  const withoutInvoice = params.get(PARAM_WITHOUT_INVOICE) === "1";
  const raw: AuctionPickupFilters = {
    from: read("from"),
    to: read("to"),
    plate: normalizePlate(read("plate")),
    invoice: withoutInvoice ? "" : read("invoice"),
    yardId: read("yardId"),
    branchId: read("branchId"),
    withoutInvoice,
  };
  // Endereço digitado à mão: o que o servidor recusaria sai do recorte (o filtro à vista é sempre o que vale).
  const errors = validatePickupFilters(raw);
  const periodOk = isDay(raw.from) && isDay(raw.to) && !errors.from && !errors.to;
  const [sort, dir] = (params.get(PARAM_SORT) ?? "").split(".");
  const page = Number(params.get(PARAM_PAGE) ?? "1");
  return {
    filters: { ...raw, from: periodOk ? raw.from : "", to: periodOk ? raw.to : "", plate: errors.plate ? "" : raw.plate },
    page: Number.isInteger(page) && page > 0 ? page : 1,
    sort: SORT_KEYS.find((key) => key === sort) ?? "released_at",
    dir: dir === "asc" ? "asc" : "desc",
    ...(params.get(PARAM_SOURCE) === "antigo" ? { source: "legacy" as const } : {}),
  };
}

export function writePickupQuery(params: URLSearchParams, query: AuctionPickupQuery | null): void {
  for (const name of [...Object.values(PARAM), PARAM_WITHOUT_INVOICE, PARAM_PAGE, PARAM_SORT, PARAM_SOURCE]) params.delete(name);
  if (!query) return;
  for (const key of Object.keys(PARAM) as (keyof typeof PARAM)[]) if (query.filters[key]) params.set(PARAM[key], query.filters[key]);
  if (query.filters.withoutInvoice) params.set(PARAM_WITHOUT_INVOICE, "1");
  if (query.source === "legacy") params.set(PARAM_SOURCE, "antigo");
  if (query.page > 1) params.set(PARAM_PAGE, String(query.page));
  if (query.sort !== "released_at" || query.dir !== "desc") params.set(PARAM_SORT, `${query.sort}.${query.dir}`);
}

export function samePickupFilters(left: AuctionPickupFilters, right: AuctionPickupFilters): boolean {
  return (Object.keys(NO_PICKUP_FILTERS) as (keyof AuctionPickupFilters)[]).every((key) => left[key] === right[key]);
}

export function buildPickupSearch(query: AuctionPickupQuery, pageSize: number): string {
  const { filters } = query;
  const search = new URLSearchParams();
  if (query.source === "legacy") search.set("source", "legacy");
  if (filters.from && filters.to) {
    search.set("released_from", filters.from);
    search.set("released_to_exclusive", nextDay(filters.to));
  }
  if (filters.plate) search.set("plate", filters.plate);
  if (filters.invoice) search.set("dfe", filters.invoice);
  if (filters.yardId) search.set("yard_id", filters.yardId);
  if (filters.branchId) search.set("branch_id", filters.branchId);
  if (filters.withoutInvoice) search.set("status", "dfe_missing");
  search.set("limit", String(pageSize));
  search.set("offset", String((query.page - 1) * pageSize));
  search.set("sort", query.sort);
  search.set("order", query.dir);
  return search.toString();
}
