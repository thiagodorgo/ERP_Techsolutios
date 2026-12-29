import { hasM03YardCarrier, M03_ARCHIVE_FINANCIAL_SOURCES } from "../legacy-import/importers/m03.js";
import { BUSINESS_TIMEZONE } from "../../config/business-time.js";
import {
  isLegacyArchiveSourceTable,
  LEGACY_PERIOD_STATES,
  LEGACY_RECORD_CLASSES,
  type LegacyArchiveSourceTable,
} from "./legacy-archive.types.js";
import {
  LEGACY_DESTINATION_FILTER_VALUES,
  LEGACY_PEOPLE_FILTER_SITUATIONS,
  type LegacyDestinationFilterValue,
  type LegacyPeopleFilter,
} from "./legacy-archive-people.js";
import { resolveLegacyWallClock } from "../legacy-import/legacy-wall-clock.js";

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

export type LegacyArchiveDetailInput = LegacyArchiveFilters & {
  readonly includeMediaCounters?: boolean;
};

export type LegacyArchiveListInput = LegacyArchiveFilters & {
  readonly limit: number;
  readonly cursor?: LegacyArchiveCursor;
  // B-LEG-M11-08b-0 — filtros de pessoas (só `usuarios`/`perfil`). `recordIds` só o serviço preenche, nunca a query.
  readonly peopleFilter?: LegacyPeopleFilter;
  readonly recordIds?: readonly string[];
};

export type LegacyArchiveCursor = { readonly businessDate: string | null; readonly id: string };

export const LEGACY_M02_INSPECTION_SOURCES = [
  "vistoria", "vistoria1", "vistoriacarro", "vistoriamoto", "vistoriacaminhao", "vistoriareboque",
] as const satisfies readonly LegacyArchiveSourceTable[];

const m02InspectionSources: ReadonlySet<LegacyArchiveSourceTable> = new Set(LEGACY_M02_INSPECTION_SOURCES);

export function isLegacyM02InspectionSource(source: LegacyArchiveSourceTable): boolean {
  return m02InspectionSources.has(source);
}

export const LEGACY_ARCHIVE_F08B_LINKED_SOURCES: ReadonlySet<LegacyArchiveSourceTable> = new Set([
  "patios", "patio_split", "itens_planilha_setor_split",
]);

export function isScopedFinancialArchiveSource(source: LegacyArchiveSourceTable): boolean {
  return hasM03YardCarrier(source) || LEGACY_ARCHIVE_F08B_LINKED_SOURCES.has(source);
}

export const LEGACY_ARCHIVE_SCOPED_SOURCES: ReadonlySet<LegacyArchiveSourceTable> = new Set([
  ...LEGACY_M02_INSPECTION_SOURCES, ...M03_ARCHIVE_FINANCIAL_SOURCES, ...LEGACY_ARCHIVE_F08B_LINKED_SOURCES,
]);

export const SCREEN_SOURCES: Readonly<Record<LegacyArchiveScreen, readonly LegacyArchiveSourceTable[]>> = {
  people: ["perfil", "usuarios", "pessoas"],
  access_log: ["log", "log_navegacao"],
  media: ["fotos"],
  yard: [
    "conferencia_evidencia", "bloqueios", "config", "conta_corrente", "duvidas", "feriados_municipais", "imobilizado_veiculos",
    "itens_planilha", "itens_planilha_setor_antiga", "marcas_fipe", "mensagens", "modelos_fipe", "notificacao",
    "origem_veiculos_uf", "ramos", "situacoes", "status_notificacao", "status_veiculos", "teste",
    "tipo_veiculo_empresa", "tipo_veiculo_fipe", "token", "veiculos_renajud", "webhook",
    "documentos_fiscais", "tabela_servicos", "unid_fed", ...LEGACY_ARCHIVE_F08B_LINKED_SOURCES,
    ...M03_ARCHIVE_FINANCIAL_SOURCES.filter((source) => source !== "conta_corrente" && source !== "itens_planilha"),
    ...LEGACY_M02_INSPECTION_SOURCES,
  ],
};

// B-LEG-M07-08 — o arquivo fiscal antigo é leitura financeira: exige `legacy_archive:read_financial`.
export const FINANCIAL_LEGACY_SOURCES: readonly LegacyArchiveSourceTable[] = [
  ...M03_ARCHIVE_FINANCIAL_SOURCES,
  "conferencia_evidencia", "webhook", "itens_planilha_setor_antiga",
  "documentos_fiscais", "tabela_servicos", "unid_fed", ...LEGACY_ARCHIVE_F08B_LINKED_SOURCES, "pessoas",
];

export const FINANCE_ARCHIVE_PROJECTED_SOURCES: ReadonlySet<LegacyArchiveSourceTable> = new Set([
  "conta_corrente", "contas", "documentos_fiscais", "itens_planilha_setor", "itens_planilha",
  "patios_planilha", "auto_socorro_planilha", "itens_planilha_setor_antiga", "patio_split",
  "itens_planilha_setor_split", "plataforma", "plataforma_valores", "tabela_servicos",
]);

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

export function parseLegacyArchiveDetailInput(query: Record<string, unknown>, timeZone: string = BUSINESS_TIMEZONE): LegacyArchiveDetailInput {
  return {
    ...parseLegacyArchiveFilters(query, timeZone),
    includeMediaCounters: optionalBoolean(query.include_media_counters, "include_media_counters_invalid"),
  };
}

export function parseLegacyArchiveListInput(query: Record<string, unknown>, timeZone: string = BUSINESS_TIMEZONE): LegacyArchiveListInput {
  const filters = parseLegacyArchiveFilters(query, timeZone);
  const limit = optionalPositiveInteger(query.limit, 50);
  if (limit > 200) throw new LegacyArchiveValidationError("limit_too_large");
  const peopleFilter = parseLegacyArchivePeopleFilter(query, filters.sourceTable);
  return {
    ...filters,
    limit,
    cursor: query.cursor === undefined ? undefined : decodeCursor(query.cursor),
    ...(peopleFilter ? { peopleFilter } : {}),
  };
}

const PEOPLE_FILTER_KEYS = ["situation", "profile_company", "profile_level", "q", "destination", "access_month"] as const;
const PROFILE_CODE = /^[\w.-]{1,20}$/;
const ACCESS_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

// B-LEG-M11-08b-0 — situação, perfil, destino e mês de acesso só em `usuarios`; busca em `usuarios` e `perfil`.
export function parseLegacyArchivePeopleFilter(query: Record<string, unknown>, sourceTable: LegacyArchiveSourceTable): LegacyPeopleFilter | undefined {
  if (PEOPLE_FILTER_KEYS.every((key) => query[key] === undefined)) return undefined;
  const usersOnly = query.situation !== undefined || query.profile_company !== undefined || query.profile_level !== undefined ||
    query.destination !== undefined || query.access_month !== undefined;
  if ((usersOnly && sourceTable !== "usuarios") || (sourceTable !== "usuarios" && sourceTable !== "perfil")) {
    throw new LegacyArchiveValidationError("people_filter_not_supported_for_source");
  }
  const situation = optionalEnum(query.situation, LEGACY_PEOPLE_FILTER_SITUATIONS, "situation_invalid");
  if ((query.profile_company === undefined) !== (query.profile_level === undefined)) throw new LegacyArchiveValidationError("profile_invalid");
  const profileCompany = optionalPattern(query.profile_company, PROFILE_CODE, "profile_invalid");
  const profileLevel = optionalPattern(query.profile_level, PROFILE_CODE, "profile_invalid");
  let q: string | undefined;
  if (query.q !== undefined) {
    q = typeof query.q === "string" ? query.q.trim() : "";
    if (q.length < 2 || q.length > 80) throw new LegacyArchiveValidationError("q_invalid");
  }
  const destination = optionalDestination(query.destination);
  const accessMonth = optionalPattern(query.access_month, ACCESS_MONTH, "access_month_invalid");
  return {
    ...(situation ? { situation } : {}),
    ...(profileCompany !== undefined && profileLevel !== undefined ? { profileCompany, profileLevel } : {}),
    ...(q !== undefined ? { q } : {}),
    ...(destination ? { destination } : {}),
    ...(accessMonth !== undefined ? { accessMonth } : {}),
  };
}

export function parseLegacyArchiveSummaryInput(query: Record<string, unknown>): { readonly screen: LegacyArchiveScreen } {
  return { screen: requireEnum(query.screen, LEGACY_ARCHIVE_SCREENS, "screen_invalid") };
}

// B-LEG-M02-15b-fix (PR-2) — 13ª rota: origem obrigatória e exata (os três parâmetros, sem paginação).
export type LegacyM02MediaCounterQuery = {
  readonly sourceSystem: string;
  readonly sourceTable: string;
  readonly sourceKey: string;
};

export function parseLegacyM02MediaCounterQuery(query: Record<string, unknown>): LegacyM02MediaCounterQuery {
  const sourceSystem = requiredNonBlankString(query.sourceSystem, "source_system_invalid");
  const sourceTable = requiredNonBlankString(query.sourceTable, "source_table_invalid");
  const sourceKey = requiredNonBlankString(query.sourceKey, "source_key_invalid");
  return { sourceSystem, sourceTable, sourceKey };
}

function requiredNonBlankString(value: unknown, reason: string): string {
  if (typeof value !== "string" || !value.trim()) throw new LegacyArchiveValidationError(reason);
  return value;
}

function optionalPattern(value: unknown, pattern: RegExp, reason: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !pattern.test(value)) throw new LegacyArchiveValidationError(reason);
  return value;
}

function optionalDestination(value: unknown): readonly LegacyDestinationFilterValue[] | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value) throw new LegacyArchiveValidationError("destination_invalid");
  const parts = value.split(",");
  if (parts.some((part) => !(LEGACY_DESTINATION_FILTER_VALUES as readonly string[]).includes(part))) {
    throw new LegacyArchiveValidationError("destination_invalid");
  }
  return [...new Set(parts)] as LegacyDestinationFilterValue[];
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

function zonedMidnightToUtc(year: number, month: number, day: number, timeZone: string): Date {
  // Meia-noite inexistente (virada do verão) resolve para o primeiro instante do dia; o limite de dia sempre existe.
  return new Date(resolveLegacyWallClock(year, month, day, 0, 0, 0, timeZone).instantMs);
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
