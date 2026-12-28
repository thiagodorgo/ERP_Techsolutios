import { z } from "zod";

import { parseBusinessDate } from "../../config/business-time.js";

import { AuctionError } from "./auction.types.js";
import type { AuctionPickupReportFilters } from "./auction-pickup-report.types.js";

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const plateKey = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, "");

export function normalizePickupPlate(value: string): string {
  return plateKey(value);
}

export function parseAuctionPickupReportFilters(query: Record<string, unknown>): AuctionPickupReportFilters {
  const source = parseEnum(query.source, ["current", "legacy"], "source", "current");
  const from = parseDay(query.released_from, "released_from");
  const to = parseDay(query.released_to_exclusive, "released_to_exclusive");
  if ((from === undefined) !== (to === undefined)) throw invalid("incomplete_period");
  if (from && to && from >= to) throw invalid("invalid_period");

  const rawPlate = readOptionalText(query.plate, "plate", 16);
  const plate = rawPlate === undefined ? undefined : normalizePickupPlate(rawPlate);
  if (plate !== undefined && !/^[A-Z0-9]{7}$/.test(plate)) throw invalid("invalid_plate");

  return {
    source,
    releasedFrom: from,
    releasedToExclusive: to,
    yardId: parseUuid(query.yard_id, "yard_id"),
    branchId: parseUuid(query.branch_id, "branch_id"),
    plate,
    dfe: readOptionalText(query.dfe, "dfe", 80),
    // B-LEG-M06-06 (parte "primeira leitura"): `documents_pending` fica FORA até a parte das cabeças de documento
    // (§3.2 do plano) — a semântica depende do termo de compromisso/liberação preso ao ato, e o produtor (05)
    // mergear sem prender `document_id+version` dos dois termos é condição de parada do plano (§9.1). Aceitá-lo aqui
    // o faria valer por `all` em silêncio; melhor 400 `invalid_status` (fail-closed) e a emenda na parte própria.
    status: parseEnum(query.status, ["all", "dfe_missing"], "status", "all"),
    limit: parseInteger(query.limit, "limit", 50, 1, 100),
    offset: parseInteger(query.offset, "offset", 0, 0, Number.MAX_SAFE_INTEGER),
    sort: parseEnum(query.sort, ["released_at", "entered_at", "plate"], "sort", "released_at"),
    order: parseEnum(query.order, ["asc", "desc"], "order", "desc"),
  };
}

function parseDay(value: unknown, field: string): Date | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !DAY_PATTERN.test(value)) throw invalid(`invalid_${field}`);
  const instant = parseBusinessDate(value);
  if (Number.isNaN(instant.getTime()) || value.startsWith("0000")) {
    throw invalid(`invalid_${field}`);
  }
  return instant;
}

function parseUuid(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  const id = z.string().uuid().safeParse(value);
  if (!id.success) throw invalid(`invalid_${field}`);
  return id.data.toLowerCase();
}

function parseInteger(value: unknown, field: string, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !/^\d+$/.test(value)) throw invalid(`invalid_${field}`);
  const requested = Number(value);
  if (requested < min || requested > max) throw invalid(`invalid_${field}`);
  return requested;
}

function readOptionalText(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > max || value.trim() === "") throw invalid(`invalid_${field}`);
  return value.trim();
}

function parseEnum<const T extends string>(value: unknown, options: readonly T[], field: string, fallback: T): T {
  if (value === undefined) return fallback;
  const match = options.find((option) => option === value);
  if (!match) throw invalid(`invalid_${field}`);
  return match;
}

function invalid(reason: string): AuctionError {
  return new AuctionError(400, "BAD_REQUEST", reason, "Filtro inválido para a consulta de retiradas.");
}
