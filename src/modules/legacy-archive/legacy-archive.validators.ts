import { BUSINESS_TIMEZONE } from "../../config/business-time.js";
import {
  isLegacyArchiveSourceTable,
  LEGACY_PERIOD_STATES,
  LEGACY_RECORD_CLASSES,
  type LegacyArchiveSourceTable,
} from "./legacy-archive.types.js";

export const LEGACY_ARCHIVE_SCREENS = ["yard", "people", "access_log", "media"] as const;
export type LegacyArchiveScreen = (typeof LEGACY_ARCHIVE_SCREENS)[number];

export type LegacyArchiveFilters = {
  readonly screen: LegacyArchiveScreen;
  readonly sourceTable: LegacyArchiveSourceTable;
  readonly recordClass?: string;
  readonly periodState?: string;
  readonly businessDateFrom?: Date;
  readonly businessDateTo?: Date;
  readonly withoutBusinessDate?: boolean;
};

export type LegacyArchiveListInput = LegacyArchiveFilters & {
  readonly limit: number;
  readonly cursor?: LegacyArchiveCursor;
};

export type LegacyArchiveCursor = { readonly businessDate: string | null; readonly id: string };

export const SCREEN_SOURCES: Readonly<Record<LegacyArchiveScreen, readonly LegacyArchiveSourceTable[]>> = {
  people: ["perfil", "usuarios", "pessoas"],
  access_log: ["log", "log_navegacao"],
  media: ["fotos"],
  yard: [
    "bloqueios", "config", "conta_corrente", "duvidas", "feriados_municipais", "imobilizado_veiculos",
    "itens_planilha", "itens_planilha_setor_antiga", "marcas_fipe", "mensagens", "modelos_fipe", "notificacao",
    "origem_veiculos_uf", "ramos", "situacoes", "status_notificacao", "status_veiculos", "teste",
    "tipo_veiculo_empresa", "tipo_veiculo_fipe", "token", "veiculos_renajud", "webhook",
    "documentos_fiscais", "tabela_servicos", "unid_fed", "patios", "patio_split", "itens_planilha_setor_split",
  ],
};

// B-LEG-M07-08 — o arquivo fiscal antigo é leitura financeira: exige `legacy_archive:read_financial`.
export const FINANCIAL_LEGACY_SOURCES: readonly LegacyArchiveSourceTable[] = [
  "conta_corrente", "webhook", "itens_planilha", "itens_planilha_setor_antiga",
  "documentos_fiscais", "tabela_servicos", "unid_fed", "patios", "patio_split", "itens_planilha_setor_split", "pessoas",
];

export function parseLegacyArchiveFilters(query: Record<string, unknown>, timeZone: string = BUSINESS_TIMEZONE): LegacyArchiveFilters {
  const screen = requireEnum(query.screen, LEGACY_ARCHIVE_SCREENS, "screen_invalid");
  const sourceTable = requireSourceTable(query.source_table);
  if (!SCREEN_SOURCES[screen].includes(sourceTable)) throw new LegacyArchiveValidationError("source_not_allowed_for_screen");
  const businessDateFrom = optionalDate(query.business_date_from, "business_date_from_invalid", false, timeZone);
  const businessDateTo = optionalDate(query.business_date_to, "business_date_to_invalid", true, timeZone);
  if (businessDateFrom && businessDateTo && businessDateFrom > businessDateTo) {
    throw new LegacyArchiveValidationError("business_date_range_invalid");
  }
  return {
    screen,
    sourceTable,
    recordClass: optionalEnum(query.record_class, LEGACY_RECORD_CLASSES, "record_class_invalid"),
    periodState: optionalEnum(query.period_state, LEGACY_PERIOD_STATES, "period_state_invalid"),
    businessDateFrom,
    businessDateTo,
    withoutBusinessDate: optionalBoolean(query.without_business_date, "without_business_date_invalid"),
  };
}

export function parseLegacyArchiveListInput(query: Record<string, unknown>, timeZone: string = BUSINESS_TIMEZONE): LegacyArchiveListInput {
  const filters = parseLegacyArchiveFilters(query, timeZone);
  const limit = optionalPositiveInteger(query.limit, 50);
  if (limit > 200) throw new LegacyArchiveValidationError("limit_too_large");
  return { ...filters, limit, cursor: query.cursor === undefined ? undefined : decodeCursor(query.cursor) };
}

export function encodeCursor(cursor: LegacyArchiveCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCursor(value: unknown): LegacyArchiveCursor {
  try {
    if (typeof value !== "string" || !value) throw new Error();
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Record<string, unknown>;
    if (typeof parsed.id !== "string" || !isUuid(parsed.id) || (parsed.businessDate !== null && typeof parsed.businessDate !== "string")) throw new Error();
    if (typeof parsed.businessDate === "string" && Number.isNaN(Date.parse(parsed.businessDate))) throw new Error();
    return { id: parsed.id, businessDate: parsed.businessDate as string | null };
  } catch {
    throw new LegacyArchiveValidationError("cursor_invalid");
  }
}

export class LegacyArchiveValidationError extends Error {
  readonly statusCode = 400;
  readonly code = "LEGACY_ARCHIVE_INVALID_REQUEST";
  constructor(readonly reason: string) {
    super("Os filtros do arquivo do sistema antigo são inválidos.");
    this.name = "LegacyArchiveValidationError";
  }
}

function requireSourceTable(value: unknown): LegacyArchiveSourceTable {
  if (typeof value !== "string" || !isLegacyArchiveSourceTable(value)) throw new LegacyArchiveValidationError("source_table_invalid");
  return value;
}

function requireEnum<T extends string>(value: unknown, values: readonly T[], reason: string): T {
  if (typeof value !== "string" || !values.includes(value as T)) throw new LegacyArchiveValidationError(reason);
  return value as T;
}

function optionalEnum<T extends string>(value: unknown, values: readonly T[], reason: string): T | undefined {
  return value === undefined ? undefined : requireEnum(value, values, reason);
}

function optionalDate(value: unknown, reason: string, endOfDay: boolean, timeZone: string): Date | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T.*Z)?$/.test(value)) throw new LegacyArchiveValidationError(reason);
  let date: Date;
  try {
    date = value.length === 10 ? businessDayBoundary(value, endOfDay, timeZone) : new Date(value);
  } catch {
    throw new LegacyArchiveValidationError(reason);
  }
  if (Number.isNaN(date.getTime())) throw new LegacyArchiveValidationError(reason);
  return date;
}

// Dia civil ancorado no `organization.timezone`: início local inclusivo e início do dia seguinte exclusivo.
// A conversão via Intl acompanha o offset do fuso na data (inclusive DST) e evita o fim inclusivo .999,
// que perderia frações aceitas por Timestamptz(6).
function businessDayBoundary(value: string, endOfDay: boolean, timeZone: string): Date {
  const [year, month, day] = value.split("-").map(Number);
  const civilUtc = new Date(Date.UTC(year!, month! - 1, day!));
  if (civilUtc.getUTCFullYear() !== year || civilUtc.getUTCMonth() + 1 !== month || civilUtc.getUTCDate() !== day) {
    return new Date(Number.NaN);
  }
  if (endOfDay) civilUtc.setUTCDate(civilUtc.getUTCDate() + 1);
  return zonedMidnightToUtc(civilUtc.getUTCFullYear(), civilUtc.getUTCMonth() + 1, civilUtc.getUTCDate(), timeZone);
}

type WallClock = { readonly year: number; readonly month: number; readonly day: number; readonly hour: number; readonly minute: number; readonly second: number };
const timeZoneFormatters = new Map<string, Intl.DateTimeFormat>();

function wallClock(instant: Date, timeZone: string): WallClock {
  let formatter = timeZoneFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    timeZoneFormatters.set(timeZone, formatter);
  }
  const parts = new Map(formatter.formatToParts(instant).map((part) => [part.type as string, part.value]));
  const value = (key: string): number => Number(parts.get(key) ?? "0");
  const hour = value("hour");
  return { year: value("year"), month: value("month"), day: value("day"), hour: hour === 24 ? 0 : hour, minute: value("minute"), second: value("second") };
}

function timeZoneOffsetMs(instant: Date, timeZone: string): number {
  const wall = wallClock(instant, timeZone);
  return Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second) - instant.getTime();
}

function zonedMidnightToUtc(year: number, month: number, day: number, timeZone: string): Date {
  const asUtc = Date.UTC(year, month - 1, day);
  let offset = timeZoneOffsetMs(new Date(asUtc), timeZone);
  let utc = asUtc - offset;
  offset = timeZoneOffsetMs(new Date(utc), timeZone);
  utc = asUtc - offset;
  return new Date(utc);
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function optionalBoolean(value: unknown, reason: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new LegacyArchiveValidationError(reason);
}

function optionalPositiveInteger(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !/^\d+$/.test(value)) throw new LegacyArchiveValidationError("limit_invalid");
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new LegacyArchiveValidationError("limit_invalid");
  return parsed;
}
