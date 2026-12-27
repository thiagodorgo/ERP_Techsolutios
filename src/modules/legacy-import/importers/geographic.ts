// B-LEG-M12-01, fatia 01a — planejador puro do cadastro geográfico legado.
// Converte as origens antigas (cidades, cidades_ibge, uf_atendida, unid_fed) em uma projeção
// tipada: códigos globais + atendidos, acervo histórico, de-para por chave natural, issues
// fechados e a partição exata por linha de origem. Nunca descarta: o que não casa vira espera.
// Não grava nada — a escrita transacional é a fatia 01b.
import { createHash } from "node:crypto";

import type { IbgeMunicipality } from "../../registry/geographic-codes/geographic-code.match.js";
import {
  importGeographicCatalog,
  type GeographicImportResult,
  type HeldGeographicEntry,
  type IbgeUf,
  type NewGeographicCodeRow,
} from "../../registry/geographic-codes/geographic-code.import.js";
import { legacyIssueKeyRef } from "../legacy-import-issues.service.js";
import type { LegacyImportIssueDraft } from "../legacy-import-issues.types.js";
import type { LegacyHistoricalRecordInput } from "../legacy-import.types.js";

// Catálogo fechado das 27 UFs — fonte autorizada pelo dono (Q-R1854-01 → D-DONO-1312):
// nomes oficiais IBGE com acento, código numérico e sigla.
export const GEOGRAPHIC_UF_CATALOG: readonly IbgeUf[] = [
  { code: "11", name: "Rondônia", uf: "RO" },
  { code: "12", name: "Acre", uf: "AC" },
  { code: "13", name: "Amazonas", uf: "AM" },
  { code: "14", name: "Roraima", uf: "RR" },
  { code: "15", name: "Pará", uf: "PA" },
  { code: "16", name: "Amapá", uf: "AP" },
  { code: "17", name: "Tocantins", uf: "TO" },
  { code: "21", name: "Maranhão", uf: "MA" },
  { code: "22", name: "Piauí", uf: "PI" },
  { code: "23", name: "Ceará", uf: "CE" },
  { code: "24", name: "Rio Grande do Norte", uf: "RN" },
  { code: "25", name: "Paraíba", uf: "PB" },
  { code: "26", name: "Pernambuco", uf: "PE" },
  { code: "27", name: "Alagoas", uf: "AL" },
  { code: "28", name: "Sergipe", uf: "SE" },
  { code: "29", name: "Bahia", uf: "BA" },
  { code: "31", name: "Minas Gerais", uf: "MG" },
  { code: "32", name: "Espírito Santo", uf: "ES" },
  { code: "33", name: "Rio de Janeiro", uf: "RJ" },
  { code: "35", name: "São Paulo", uf: "SP" },
  { code: "41", name: "Paraná", uf: "PR" },
  { code: "42", name: "Santa Catarina", uf: "SC" },
  { code: "43", name: "Rio Grande do Sul", uf: "RS" },
  { code: "50", name: "Mato Grosso do Sul", uf: "MS" },
  { code: "51", name: "Mato Grosso", uf: "MT" },
  { code: "52", name: "Goiás", uf: "GO" },
  { code: "53", name: "Distrito Federal", uf: "DF" },
];

export const GEOGRAPHIC_FIELD_DESTINATIONS = ["active", "historical", "record_map", "structure_only"] as const;

// Matriz dos 16 campos M12 do esquema esperado: cada coluna antiga tem ao menos um destino.
// Consultada somente pelo teste (T-P-03); o planejador usa a matriz interna de estrutura abaixo.
export const GEOGRAPHIC_SOURCE_TABLES = {
  cidades: {
    cid_id: ["record_map", "historical"],
    cid_cod: ["historical"],
    cid_nome: ["active", "historical"],
    cid_id_uf: ["historical"],
    cid_uf: ["active", "historical"],
    cid_apagao: ["historical"],
    cid_apagado: ["historical"],
  },
  cidades_ibge: {
    cid_cod: ["active", "historical", "record_map"],
    cid_nome: ["active", "historical"],
    cid_uf: ["active", "historical"],
  },
  uf_atendida: {
    uf_id: ["record_map", "historical"],
    uf_sigla: ["active", "historical"],
    uf_apagado: ["historical"],
  },
  unid_fed: {
    uf_uf: ["historical"],
    uf_cod_ibge: ["historical"],
  },
  tabela_servicos: {
    ts_cidade: ["structure_only"],
  },
} as const;

const GEOGRAPHIC_STRUCTURE_ONLY_COLUMNS = [
  { sourceTable: "tabela_servicos", sourceColumn: "ts_cidade" },
] as const;

const GEOGRAPHIC_PAYLOAD_SCHEMA_VERSION = "geography@1";
const GEOGRAPHIC_HISTORICAL_RECORD_CLASS: LegacyHistoricalRecordInput["recordClass"] = "historical";

// --- Linhas antigas tipadas (não aceitar objeto solto). ---

export type LegacyCidadeRow = Readonly<Record<string, unknown>> & {
  readonly cid_id?: unknown;
  readonly cid_cod?: unknown;
  readonly cid_nome?: unknown;
  readonly cid_id_uf?: unknown;
  readonly cid_uf?: unknown;
  readonly cid_apagao?: unknown;
  readonly cid_apagado?: unknown;
};

export type LegacyCidadeIbgeRow = Readonly<Record<string, unknown>> & {
  readonly cid_cod?: unknown;
  readonly cid_nome?: unknown;
  readonly cid_uf?: unknown;
};

export type LegacyUfAtendidaRow = Readonly<Record<string, unknown>> & {
  readonly uf_id?: unknown;
  readonly uf_sigla?: unknown;
  readonly uf_apagado?: unknown;
};

export type LegacyUnidFedRow = Readonly<Record<string, unknown>> & {
  readonly uf_uf?: unknown;
  readonly uf_cod_ibge?: unknown;
};

export type LegacyTabelaServicosRow = Readonly<Record<string, unknown>> & {
  readonly ts_cidade?: unknown;
};

// --- Saída da projeção. ---

export type LegacyGeographyMapIntent = {
  readonly sourceTable: string;
  readonly sourceColumn: string;
  readonly sourceKey: string;
  readonly targetModel: "GeographicCode";
  readonly targetCode: string;
  readonly targetKind: "MUNICIPIO" | "UF";
  readonly isAttended: boolean;
};

export type LegacyGeographyStructureOnlyTable = {
  readonly sourceTable: string;
  readonly sourceColumn: string;
  readonly destination: "structure_only";
  readonly observedRows: number;
};

export type LegacyGeographySourceAccounting = {
  readonly sourceTable: string;
  readonly total: number;
  readonly projected: number;
  readonly held: number;
  readonly structureOnly: number;
};

export type LegacyGeographyCounters = {
  readonly total: number;
  readonly projected: number;
  readonly held: number;
  readonly structureOnly: number;
};

export type LegacyGeographyProjection = {
  readonly codes: readonly NewGeographicCodeRow[];
  readonly historicalRecords: readonly LegacyHistoricalRecordInput[];
  readonly mapIntents: readonly LegacyGeographyMapIntent[];
  readonly issues: readonly LegacyImportIssueDraft[];
  readonly structureOnlyTables: readonly LegacyGeographyStructureOnlyTable[];
  readonly counters: LegacyGeographyCounters;
  readonly sourceAccounting: readonly LegacyGeographySourceAccounting[];
};

export type PlanLegacyGeographyInput = {
  readonly sourceSystem: string;
  readonly version: string;
  readonly cidades: readonly LegacyCidadeRow[];
  readonly cidadesIbge: readonly LegacyCidadeIbgeRow[];
  readonly ufAtendida: readonly LegacyUfAtendidaRow[];
  readonly unidFed: readonly LegacyUnidFedRow[];
  readonly tabelaServicos: readonly LegacyTabelaServicosRow[];
};

export function planLegacyGeography(input: PlanLegacyGeographyInput): LegacyGeographyProjection {
  // Uma linha na origem de estrutura só existe por emenda de destino (R1 E5 / §5).
  if (input.tabelaServicos.length > 0) {
    throw new Error("legacy_geographic_tabela_servicos_row_requires_amendment");
  }

  const municipalities = municipalityRows(input.cidadesIbge);
  const ufs = ufRows(input.unidFed);

  const attendedCities = input.cidades
    .filter((row) => !isDeleted(row.cid_apagado))
    .map((row) => ({
      name: text(row.cid_nome) ?? "",
      uf: text(row.cid_uf) ?? "",
      cidCod: key(row.cid_cod) ?? "",
    }));
  const attendedUfs = input.ufAtendida
    .filter((row) => !isDeleted(row.uf_apagado))
    .map((row) => ({ uf: text(row.uf_sigla) ?? "" }));

  const catalog = importGeographicCatalog({
    municipalities,
    ufs,
    attendedCities,
    attendedUfs,
    version: input.version,
  });

  const historicalRecords = historicalRecordsForGeography({
    sourceSystem: input.sourceSystem,
    cidades: input.cidades,
    cidadesIbge: input.cidadesIbge,
    ufAtendida: input.ufAtendida,
  });

  const mapIntents = buildMapIntents(catalog, input.cidades, input.cidadesIbge, input.ufAtendida);
  const issues = buildHeldIssues(input.sourceSystem, catalog, input.cidades, input.ufAtendida);

  const structureOnlyTables: LegacyGeographyStructureOnlyTable[] = GEOGRAPHIC_STRUCTURE_ONLY_COLUMNS.map(
    ({ sourceTable, sourceColumn }) => ({
      sourceTable,
      sourceColumn,
      destination: "structure_only",
      observedRows: 0,
    }),
  );

  const heldCities = catalog.held.filter((entry) => entry.source === "cidades").length;
  const heldUfs = catalog.held.filter((entry) => entry.source === "uf_atendida").length;

  const sourceAccounting: LegacyGeographySourceAccounting[] = [
    account("cidades_ibge", input.cidadesIbge.length, 0, 0),
    account("unid_fed", input.unidFed.length, 0, 0),
    account("cidades", input.cidades.length, heldCities, 0),
    account("uf_atendida", input.ufAtendida.length, heldUfs, 0),
    account("tabela_servicos", 0, 0, 0),
  ];

  assertGeographicPartition(sourceAccounting);

  const counters: LegacyGeographyCounters = {
    total: sourceAccounting.reduce((sum, row) => sum + row.total, 0),
    projected: sourceAccounting.reduce((sum, row) => sum + row.projected, 0),
    held: sourceAccounting.reduce((sum, row) => sum + row.held, 0),
    structureOnly: sourceAccounting.reduce((sum, row) => sum + row.structureOnly, 0),
  };

  return {
    codes: [...catalog.global, ...catalog.attended],
    historicalRecords,
    mapIntents,
    issues,
    structureOnlyTables,
    counters,
    sourceAccounting,
  };
}

export function municipalityRows(rows: readonly LegacyCidadeIbgeRow[]): IbgeMunicipality[] {
  return rows.map((row) => ({
    code: requiredKey(row.cid_cod, "legacy_cidades_ibge_code_missing"),
    name: requiredKey(row.cid_nome, "legacy_cidades_ibge_name_missing"),
    uf: requiredKey(row.cid_uf, "legacy_cidades_ibge_uf_missing"),
  }));
}

export function ufRows(rows: readonly LegacyUnidFedRow[]): IbgeUf[] {
  const byCode = new Map(GEOGRAPHIC_UF_CATALOG.map((uf) => [uf.code, uf]));
  const bySigla = new Map(GEOGRAPHIC_UF_CATALOG.map((uf) => [uf.uf.trim().toUpperCase(), uf]));
  return rows.map((row) => {
    const code = key(row.uf_cod_ibge);
    const byCodeHit = code ? byCode.get(code) : undefined;
    if (byCodeHit) return byCodeHit;
    const sigla = text(row.uf_uf);
    const bySiglaHit = sigla ? bySigla.get(sigla.trim().toUpperCase()) : undefined;
    if (bySiglaHit) return bySiglaHit;
    throw new Error("legacy_geographic_unid_fed_unknown");
  });
}

export function historicalRecordsForGeography(
  input: Pick<PlanLegacyGeographyInput, "sourceSystem" | "cidades" | "cidadesIbge" | "ufAtendida">,
): LegacyHistoricalRecordInput[] {
  const records: LegacyHistoricalRecordInput[] = [];

  for (const row of input.cidadesIbge) {
    records.push(
      historicalRecord(
        input.sourceSystem,
        "cidades_ibge",
        requiredKey(row.cid_cod, "legacy_cidades_ibge_code_missing"),
        payloadOf("cidades_ibge", row),
      ),
    );
  }

  for (const row of input.cidades) {
    records.push(cidadeHistoricalRecord(input.sourceSystem, row));
  }

  for (const row of input.ufAtendida) {
    records.push(
      historicalRecord(
        input.sourceSystem,
        "uf_atendida",
        nonZeroKey(row.uf_id) ?? requiredKey(row.uf_id, "legacy_uf_atendida_source_key_missing"),
        payloadOf("uf_atendida", row),
      ),
    );
  }

  return records;
}

export function issueForHeldGeography(
  sourceSystem: string,
  entry: HeldGeographicEntry,
  sourceKey: string,
): LegacyImportIssueDraft {
  const sourceKeyRef = legacyIssueKeyRef(sourceSystem, entry.source, sourceKey);
  if (entry.reason === "empty_code") {
    return {
      sourceTable: entry.source,
      sourceKeyRef,
      issueCode: "GEOGRAPHIC_EMPTY_CODE",
      severity: "review",
      reason: "cid_cod vazio sem nome+UF exatos no catálogo IBGE; original preservado para decisão.",
    };
  }
  if (entry.reason === "name_mismatch") {
    return {
      sourceTable: entry.source,
      sourceKeyRef,
      issueCode: "GEOGRAPHIC_NAME_MISMATCH",
      severity: "review",
      reason: "grafia divergente com código de origem; a sugestão nunca vira escrita.",
    };
  }
  return {
    sourceTable: entry.source,
    sourceKeyRef,
    issueCode: "GEOGRAPHIC_EXTRA_UF",
    severity: "review",
    reason: entry.uf
      ? `UF atendida "${entry.uf}" sem canônica no catálogo IBGE.`
      : "UF atendida sem canônica no catálogo IBGE.",
  };
}

export function assertGeographicPartition(accounting: readonly LegacyGeographySourceAccounting[]): void {
  for (const row of accounting) {
    if (row.total !== row.projected + row.held + row.structureOnly) {
      throw new Error(
        `legacy_geographic_partition:${row.sourceTable}:${row.total}:${row.projected}:${row.held}:${row.structureOnly}`,
      );
    }
  }
}

// --- Interno. ---

function account(sourceTable: string, total: number, held: number, structureOnly: number): LegacyGeographySourceAccounting {
  return { sourceTable, total, projected: total - held - structureOnly, held, structureOnly };
}

function buildMapIntents(
  catalog: GeographicImportResult,
  cidades: readonly LegacyCidadeRow[],
  cidadesIbge: readonly LegacyCidadeIbgeRow[],
  ufAtendida: readonly LegacyUfAtendidaRow[],
): LegacyGeographyMapIntent[] {
  const intents: LegacyGeographyMapIntent[] = [];

  for (const row of cidadesIbge) {
    const code = requiredKey(row.cid_cod, "legacy_cidades_ibge_code_missing");
    intents.push({
      sourceTable: "cidades_ibge",
      sourceColumn: "cid_cod",
      sourceKey: code,
      targetModel: "GeographicCode",
      targetCode: code,
      targetKind: "MUNICIPIO",
      isAttended: false,
    });
  }

  const heldCity = new Set(
    catalog.held
      .filter((entry) => entry.source === "cidades")
      .map((entry) => heldCityIdentity(entry.name ?? "", entry.uf ?? "", entry.legacyCode ?? "")),
  );
  const attendedMunicipalityCodes = catalog.attended
    .filter((code) => code.kind === "MUNICIPIO")
    .map((code) => code.code);
  let municipalityIndex = 0;
  for (const row of cidades) {
    if (isDeleted(row.cid_apagado)) continue;
    const name = text(row.cid_nome) ?? "";
    const uf = text(row.cid_uf) ?? "";
    const cidCod = key(row.cid_cod) ?? "";
    if (heldCity.has(heldCityIdentity(name, uf, cidCod))) continue;
    const targetCode = expectCode(
      attendedMunicipalityCodes,
      municipalityIndex,
      "legacy_geographic_municipality_attended_mismatch",
    );
    municipalityIndex += 1;
    intents.push({
      sourceTable: "cidades",
      sourceColumn: "cid_id",
      sourceKey: nonZeroKey(row.cid_id) ?? requiredKey(row.cid_id, "legacy_cidade_source_key_missing"),
      targetModel: "GeographicCode",
      targetCode,
      targetKind: "MUNICIPIO",
      isAttended: true,
    });
  }

  const heldUf = new Set(
    catalog.held
      .filter((entry) => entry.source === "uf_atendida")
      .map((entry) => (entry.uf ?? "").trim().toUpperCase()),
  );
  const attendedUfCodes = catalog.attended.filter((code) => code.kind === "UF").map((code) => code.code);
  let ufIndex = 0;
  for (const row of ufAtendida) {
    if (isDeleted(row.uf_apagado)) continue;
    const sigla = text(row.uf_sigla) ?? "";
    if (heldUf.has(sigla.trim().toUpperCase())) continue;
    const targetCode = expectCode(attendedUfCodes, ufIndex, "legacy_geographic_uf_attended_mismatch");
    ufIndex += 1;
    intents.push({
      sourceTable: "uf_atendida",
      sourceColumn: "uf_id",
      sourceKey: nonZeroKey(row.uf_id) ?? requiredKey(row.uf_id, "legacy_uf_atendida_source_key_missing"),
      targetModel: "GeographicCode",
      targetCode,
      targetKind: "UF",
      isAttended: true,
    });
  }

  return intents;
}

function buildHeldIssues(
  sourceSystem: string,
  catalog: GeographicImportResult,
  cidades: readonly LegacyCidadeRow[],
  ufAtendida: readonly LegacyUfAtendidaRow[],
): LegacyImportIssueDraft[] {
  const citySourceKeyByHeld = new Map<string, string[]>();
  for (const row of cidades) {
    if (isDeleted(row.cid_apagado)) continue;
    const name = text(row.cid_nome) ?? "";
    const uf = text(row.cid_uf) ?? "";
    const cidCod = key(row.cid_cod) ?? "";
    const identity = heldCityIdentity(name, uf, cidCod);
    const keys = citySourceKeyByHeld.get(identity) ?? [];
    keys.push(nonZeroKey(row.cid_id) ?? requiredKey(row.cid_id, "legacy_cidade_source_key_missing"));
    citySourceKeyByHeld.set(identity, keys);
  }

  const ufSourceKeyByHeld = new Map<string, string[]>();
  for (const row of ufAtendida) {
    if (isDeleted(row.uf_apagado)) continue;
    const sigla = text(row.uf_sigla) ?? "";
    const identity = sigla.trim().toUpperCase();
    const keys = ufSourceKeyByHeld.get(identity) ?? [];
    keys.push(nonZeroKey(row.uf_id) ?? requiredKey(row.uf_id, "legacy_uf_atendida_source_key_missing"));
    ufSourceKeyByHeld.set(identity, keys);
  }

  return catalog.held.map((entry) => {
    const sourceKey =
      entry.source === "cidades"
        ? citySourceKeyByHeld.get(heldCityIdentity(entry.name ?? "", entry.uf ?? "", entry.legacyCode ?? ""))?.shift()
        : ufSourceKeyByHeld.get((entry.uf ?? "").trim().toUpperCase())?.shift();
    if (!sourceKey) throw new Error("legacy_geographic_held_source_key_missing");
    return issueForHeldGeography(sourceSystem, entry, sourceKey);
  });
}

function cidadeHistoricalRecord(sourceSystem: string, row: LegacyCidadeRow): LegacyHistoricalRecordInput {
  const sourceKey = nonZeroKey(row.cid_id) ?? requiredKey(row.cid_id, "legacy_cidade_source_key_missing");
  const payload = payloadOf("cidades", row);
  if (isDeleted(row.cid_apagado)) {
    return {
      sourceSystem,
      sourceTable: "cidades",
      sourceKey,
      recordClass: "historical",
      periodState: "historical",
      businessDate: null,
      payload,
      payloadSchemaVersion: GEOGRAPHIC_PAYLOAD_SCHEMA_VERSION,
      integritySha256: sha256(canonicalJson(payload)),
      attachments: [],
      recordMaps: [],
    };
  }
  return historicalRecord(sourceSystem, "cidades", sourceKey, payload);
}

function historicalRecord(
  sourceSystem: string,
  sourceTable: string,
  sourceKey: string,
  payload: Readonly<Record<string, unknown>>,
): LegacyHistoricalRecordInput {
  return {
    sourceSystem,
    sourceTable,
    sourceKey,
    recordClass: GEOGRAPHIC_HISTORICAL_RECORD_CLASS,
    periodState: "historical",
    businessDate: null,
    payload,
    payloadSchemaVersion: GEOGRAPHIC_PAYLOAD_SCHEMA_VERSION,
    integritySha256: sha256(canonicalJson(payload)),
    attachments: [],
    recordMaps: [],
  };
}

function payloadOf(sourceTable: string, row: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const payload: Record<string, unknown> = {};
  for (const [column, value] of Object.entries(row)) {
    payload[column] = jsonValue(value, `${sourceTable}.${column}`);
  }
  return payload;
}

function jsonValue(value: unknown, column: string): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  throw new Error(`legacy_geographic_value_invalid:${column}`);
}

function canonicalJson(value: Readonly<Record<string, unknown>>): string {
  return JSON.stringify(Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right))));
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function heldCityIdentity(name: string, uf: string, cidCod: string): string {
  return `${name}\u0000${uf}\u0000${cidCod}`;
}

function expectCode(codes: readonly string[], index: number, reason: string): string {
  const code = codes[index];
  if (code === undefined) throw new Error(reason);
  return code;
}

function requiredKey(value: unknown, reason: string): string {
  const normalized = key(value);
  if (!normalized) throw new Error(reason);
  return normalized;
}

function key(value: unknown): string | undefined {
  const normalized = value === null || value === undefined ? "" : String(value).trim();
  return normalized || undefined;
}

function nonZeroKey(value: unknown): string | null {
  const normalized = value === null || value === undefined ? "" : String(value).trim();
  return normalized && normalized !== "0" ? normalized : null;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

function isDeleted(value: unknown): boolean {
  return typeof value === "string" && value.trim().toUpperCase() === "S";
}