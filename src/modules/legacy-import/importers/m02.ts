// B-LEG-M02-15a — planejador PURO das vistorias históricas (E2.3-D2 a D5, com as trocas de E3.2).
// Lê as linhas das 6 tabelas reais de vistoria (catálogo exportado de yard-checklist.catalog.ts) e
// produz, por linha: o payload íntegro do acervo com seu hash canônico, o mapa (época, tipo, sentido),
// as pendências explícitas (D7) e, somente quando tudo está comprovado, o candidato a run histórica
// com suas respostas. Não abre banco, não grava nada e não descarta linha nenhuma: toda linha vira
// acervo + mapa; a run é consequência da evidência (D5).
//
// A régua de data/hora é IMPORTADA do contrato do M01 (parseM01LegacyDate, parseM01LegacyTime,
// composeM01SourceInstant, M01_SOURCE_TIME_ZONE) — o projetor não tem cópia dela.

import { createHash } from "node:crypto";

import {
  YARD_CHECKLIST_SOURCE_TABLES,
  YARD_CHECKLIST_TEMPLATE_DEFINITIONS,
} from "../../checklists/yard-checklist.catalog.js";
import type { ChecklistComponentType } from "../../checklists/checklist.types.js";
import type { YardVehicleInspectionType } from "../../checklists/yard-checklist.types.js";
import {
  M01_SOURCE_TIME_ZONE,
  composeM01SourceInstant,
  m01LegacyWallTimeExists,
  parseM01LegacyDate,
  parseM01LegacyTime,
} from "../contracts/m01-load-contract.js";

export type LegacyM02SourceRow = Readonly<Record<string, unknown>>;

export type LegacyM02TableInput = {
  readonly name: string;
  readonly rows: readonly LegacyM02SourceRow[];
};

export type LegacyM02ProjectionPlanInput = {
  /** Data do original da virada; teto de plausibilidade da régua do M01 (nunca o relógio da máquina). */
  readonly snapshotDate: string;
  readonly tables: readonly LegacyM02TableInput[];
};

/** Classe do problema citada no motivo da pendência (D7); nunca texto livre da linha. */
export type LegacyM02IssueClass =
  | "absent"
  | "malformed"
  | "impossible_calendar"
  | "implausible"
  | "time_malformed"
  | "nonexistent_local_time"
  | "not_in_vocabulary"
  | "no_unique_destination"
  | "ambiguous_destination";

export type PlannedLegacyM02Issue = {
  readonly code: "UNKNOWN_CODE" | "DATE_IMPOSSIBLE" | "ORPHAN_PARENT";
  readonly column: string;
  readonly issueClass: LegacyM02IssueClass;
};

export type PlannedLegacyM02Answer = {
  /** Chave do componente no catálogo: `<tabela>.<coluna>`. */
  readonly componentKey: string;
  readonly value: string | number;
};

export type PlannedLegacyM02Run = {
  readonly role: "custody_yard" | "custody_exit";
  /** Instante UTC composto pela régua do M01 (data civil + hora no fuso de origem). */
  readonly startedAt: string;
  readonly completedAt: string;
  readonly answers: readonly PlannedLegacyM02Answer[];
};

export type PlannedLegacyM02Row = {
  readonly sourceTable: string;
  readonly sourceKey: string;
  readonly vehicleInspectionType: YardVehicleInspectionType;
  /** Todas as colunas do catálogo, com o valor exatamente como veio; assinaturas viram marcador/null. */
  readonly payload: Readonly<Record<string, unknown>>;
  readonly integritySha256: string;
  /** Colunas de assinatura PREENCHIDAS: cada uma vira uma linha pending_ingestion em historical_attachments. */
  readonly signatureColumns: readonly string[];
  /** Data civil válida (aaaa-mm-dd) mesmo quando a linha espera por outro motivo; null sem data válida. */
  readonly businessDate: string | null;
  readonly epoch: string;
  readonly direction: "E" | "S" | null;
  readonly vehicleSourceKey: string | null;
  readonly issues: readonly PlannedLegacyM02Issue[];
  /** Candidato a run; null quando qualquer condição de D5 falha. O veículo é resolvido pelo executor (D6). */
  readonly run: PlannedLegacyM02Run | null;
};

export type LegacyM02ProjectionPlan = {
  readonly rows: readonly PlannedLegacyM02Row[];
};

type M02TableSpec = {
  readonly name: string;
  readonly vehicleInspectionType: YardVehicleInspectionType;
  readonly columns: readonly string[];
  readonly keyColumn: string;
  readonly vehicleColumn: string;
  readonly directionColumn: string;
  readonly dateColumn: string;
  readonly timeColumn: string | null;
  readonly kmColumn: string | null;
};

// D1 — colunas técnicas por tabela, declaradas aqui; tabelas, tipos e colunas vêm do catálogo exportado.
const TECHNICAL_BY_TABLE: Readonly<Record<string, {
  keyColumn: string;
  vehicleColumn: string;
  directionColumn: string;
  dateColumn: string;
  timeColumn: string | null;
  kmColumn: string | null;
}>> = {
  vistoria: {
    keyColumn: "vev_id",
    vehicleColumn: "vev_id_veiculo",
    directionColumn: "vev_es",
    dateColumn: "vev_data_vistoria",
    timeColumn: null,
    kmColumn: "vev_km",
  },
  vistoria1: {
    keyColumn: "vi_id",
    vehicleColumn: "vi_id_veiculo",
    directionColumn: "vi_es",
    dateColumn: "vi_data",
    timeColumn: "vi_hora",
    kmColumn: "vi_km",
  },
  vistoriacarro: {
    keyColumn: "vi_id",
    vehicleColumn: "vi_id_veic",
    directionColumn: "vi_es",
    dateColumn: "vi_data",
    timeColumn: "vi_hora",
    kmColumn: "vi_km",
  },
  vistoriamoto: {
    keyColumn: "vi_id",
    vehicleColumn: "vi_id_veic",
    directionColumn: "vi_es",
    dateColumn: "vi_data",
    timeColumn: "vi_hora",
    kmColumn: "vi_km",
  },
  vistoriacaminhao: {
    keyColumn: "vi_id",
    vehicleColumn: "vi_id_veic",
    directionColumn: "vi_es",
    dateColumn: "vi_data",
    timeColumn: "vi_hora",
    kmColumn: "vi_km",
  },
  vistoriareboque: {
    keyColumn: "vi_id",
    vehicleColumn: "vi_id_veic",
    directionColumn: "vi_es",
    dateColumn: "vi_data",
    timeColumn: "vi_hora",
    kmColumn: null,
  },
};

export const LEGACY_M02_TABLE_SPECS: readonly M02TableSpec[] = YARD_CHECKLIST_SOURCE_TABLES.map((source) => {
  const technical = TECHNICAL_BY_TABLE[source.table];
  if (!technical) throw new Error(`legacy_m02_catalog_without_spec:${source.table}`);
  return {
    name: source.table,
    vehicleInspectionType: source.vehicleInspectionType,
    columns: source.columns,
    ...technical,
  };
});

const SPEC_BY_TABLE: ReadonlyMap<string, M02TableSpec> = new Map(
  LEGACY_M02_TABLE_SPECS.map((spec) => [spec.name, spec]),
);

/** Tipo de componente por `<tabela>.<coluna>`, derivado do catálogo (sem lista própria de prefixos). */
const COMPONENT_TYPE_BY_KEY: ReadonlyMap<string, ChecklistComponentType> = new Map(
  YARD_CHECKLIST_TEMPLATE_DEFINITIONS.flatMap((definition) =>
    definition.components.map((component) => [component.key, component.type] as const),
  ),
);

const ITEM_VALUES = new Set(["S", "N", "A"]);
const DMY = /^(\d{2})\/(\d{2})\/(\d{4})$/;

function canonicalJson(value: Readonly<Record<string, unknown>>): string {
  return JSON.stringify(Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right))));
}

export function legacyM02PayloadHash(payload: Readonly<Record<string, unknown>>): string {
  return createHash("sha256").update(canonicalJson(payload), "utf8").digest("hex");
}

export type LegacyM02InspectionManifest = Readonly<Record<string, {
  readonly count: number;
  readonly digest: string;
}>>;

export function buildLegacyM02InspectionManifest(
  tables: readonly LegacyM02TableInput[],
): LegacyM02InspectionManifest {
  return Object.fromEntries(tables.map(({ name, rows }) => {
    // Ordenar os digests mantém a multiplicidade sem depender da ordem de extração.
    const rowDigests = rows.map((row) => createHash("sha256").update(JSON.stringify(row, (_key, value: unknown) => {
      if (typeof value === "bigint") return { $bigint: value.toString() };
      if (!value || typeof value !== "object" || Array.isArray(value)) return value;
      return Object.fromEntries(Object.keys(value).sort().map((key) => [key, (value as Record<string, unknown>)[key]]));
    })).digest("hex")).sort();
    const digest = createHash("sha256").update(rowDigests.join("")).digest("hex");
    return [name, { count: rows.length, digest }];
  }));
}

export function assertLegacyM02InspectionManifest(
  checkpoint: unknown,
  incoming: LegacyM02InspectionManifest | undefined,
): void {
  const saved = (checkpoint as { m02InspectionManifest?: LegacyM02InspectionManifest } | null)?.m02InspectionManifest;
  // Lotes anteriores à guarda passam a registrar a identidade na próxima conclusão.
  if (saved === undefined) return;
  const mismatch = () => new Error("legacy_import_checkpoint_identity_mismatch:m02_inspection_manifest");
  if (!saved || !incoming || Object.keys(saved).length !== Object.keys(incoming).length) throw mismatch();
  for (const [table, expected] of Object.entries(incoming)) {
    const actual = saved[table];
    if (actual?.count !== expected.count || actual.digest !== expected.digest) throw mismatch();
  }
}

function componentType(table: string, column: string): ChecklistComponentType | "technical" {
  return COMPONENT_TYPE_BY_KEY.get(`${table}.${column}`) ?? "technical";
}

function isFilled(value: unknown): boolean {
  return value !== null && value !== undefined && String(value).trim() !== "";
}

function epochForYear(year: number): string {
  if (year <= 2019) return "pre_2020";
  if (year <= 2025) return `y${year}`;
  return "undetermined";
}

/** Data civil no fuso de origem a partir do instante UTC (guarda do dia, E3.2-D5.4). */
function civilDateInSourceZone(instantUtc: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: M01_SOURCE_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(instantUtc));
}

/** Resultado da régua de data (E3.2-D5.1): as duas formas passam pela MESMA função do M01. */
type M02DateOutcome =
  | { readonly status: "absent" }
  | { readonly status: "invalid"; readonly issueClass: "malformed" | "impossible_calendar" | "implausible" }
  | { readonly status: "valid"; readonly civilDate: string };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[ T]00:00:00)?$/;

function parseCivilDate(raw: unknown, snapshotDate: string): M02DateOutcome {
  if (raw === null || raw === undefined) return { status: "absent" };
  if (typeof raw !== "string") return { status: "invalid", issueClass: "malformed" };
  const text = raw.trim();
  if (text === "") return { status: "absent" };
  let iso: string | null = null;
  if (ISO_DATE.test(text)) {
    iso = text.slice(0, 10);
  } else {
    const dmy = DMY.exec(text);
    if (dmy) iso = `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  }
  if (iso === null) return { status: "invalid", issueClass: "malformed" };
  const parsed = parseM01LegacyDate(iso, snapshotDate);
  if (parsed.kind === "absent") return { status: "absent" };
  if (parsed.kind === "invalid") return { status: "invalid", issueClass: parsed.code };
  return { status: "valid", civilDate: parsed.civilDate };
}

/** Itens S/N/A (D5.4): vocabulário depois de aparar e maiuscular; nada é inventado. */
function normalizeItemValue(raw: unknown): string | null {
  if (!isFilled(raw)) return null;
  return String(raw).trim().toUpperCase();
}

function signatureColumnsOf(spec: M02TableSpec): readonly string[] {
  return spec.columns.filter((column) => componentType(spec.name, column) === "signature");
}

function validateSourceRow(spec: M02TableSpec, row: LegacyM02SourceRow): string {
  // D2 — coluna fora do catálogo ou coluna do catálogo faltando: erro antes de qualquer escrita.
  const allowed = new Set(spec.columns);
  const received = Object.keys(row).sort();
  const unexpected = received.filter((column) => !allowed.has(column));
  if (unexpected.length > 0) throw new Error(`legacy_row_unexpected_columns:${spec.name}:${unexpected.join(",")}`);
  const missing = spec.columns.filter((column) => !(column in row));
  if (missing.length > 0) throw new Error(`legacy_row_missing_columns:${spec.name}:${missing.join(",")}`);

  const rawKey = row[spec.keyColumn];
  const sourceKey = rawKey === null || rawKey === undefined ? "" : String(rawKey).trim();
  if (sourceKey === "") throw new Error(`legacy_m02_source_key_missing:${spec.name}`);
  return sourceKey;
}

function requireTableSpec(name: string): M02TableSpec {
  const spec = SPEC_BY_TABLE.get(name);
  if (!spec) throw new Error(`legacy_m02_unknown_table:${name}`);
  return spec;
}

export function assertLegacyM02ProjectionInput(input: LegacyM02ProjectionPlanInput): void {
  for (const table of input.tables) {
    const spec = requireTableSpec(table.name);
    for (const row of table.rows) validateSourceRow(spec, row);
  }
}

function planRow(spec: M02TableSpec, row: LegacyM02SourceRow, snapshotDate: string): PlannedLegacyM02Row {
  const sourceKey = validateSourceRow(spec, row);

  // E3.2-D3 — payload com TODAS as colunas do catálogo, valor exatamente como veio; a única exceção
  // são as colunas de assinatura, que viram marcador de pendência (os bytes são da 15b).
  const signatures = new Set(signatureColumnsOf(spec));
  const payload: Record<string, unknown> = {};
  const signatureColumns: string[] = [];
  for (const column of spec.columns) {
    const value = row[column];
    if (signatures.has(column)) {
      if (isFilled(value)) {
        payload[column] = { availability: "pending_ingestion" };
        signatureColumns.push(column);
      } else {
        payload[column] = null;
      }
      continue;
    }
    payload[column] = value === undefined ? null : value;
  }
  const integritySha256 = legacyM02PayloadHash(payload);

  const issues: PlannedLegacyM02Issue[] = [];

  // D5(a) — sentido E/S depois de aparar e maiuscular; qualquer outra coisa vai à espera (D7).
  const directionText = isFilled(row[spec.directionColumn]) ? String(row[spec.directionColumn]).trim().toUpperCase() : "";
  let direction: "E" | "S" | null = null;
  if (directionText === "E" || directionText === "S") {
    direction = directionText;
  } else {
    issues.push({
      code: "UNKNOWN_CODE",
      column: spec.directionColumn,
      issueClass: directionText === "" ? "absent" : "not_in_vocabulary",
    });
  }

  // E3.2-D5 — data, hora, instante e guarda do dia pela régua IMPORTADA do M01.
  const dateOutcome = parseCivilDate(row[spec.dateColumn], snapshotDate);
  const businessDate = dateOutcome.status === "valid" ? dateOutcome.civilDate : null;
  if (dateOutcome.status !== "valid") {
    issues.push({
      code: "DATE_IMPOSSIBLE",
      column: spec.dateColumn,
      issueClass: dateOutcome.status === "absent" ? "absent" : dateOutcome.issueClass,
    });
  }
  let time: string | null = null;
  let timeRejected = false;
  if (dateOutcome.status === "valid" && spec.timeColumn !== null && isFilled(row[spec.timeColumn])) {
    time = parseM01LegacyTime(row[spec.timeColumn]);
    if (time === null) {
      timeRejected = true;
      issues.push({ code: "DATE_IMPOSSIBLE", column: spec.timeColumn, issueClass: "time_malformed" });
    }
  }
  let instantUtc: string | null = null;
  if (dateOutcome.status === "valid" && !timeRejected) {
    const composed = composeM01SourceInstant(dateOutcome.civilDate, time);
    if ((time === null || m01LegacyWallTimeExists(dateOutcome.civilDate, time)) && civilDateInSourceZone(composed.instantUtc) === dateOutcome.civilDate) {
      instantUtc = composed.instantUtc;
    } else {
      issues.push({
        code: "DATE_IMPOSSIBLE",
        column: spec.timeColumn ?? spec.dateColumn,
        issueClass: "nonexistent_local_time",
      });
    }
  }

  // D5(c) — km vazio ou inteiro não negativo; nada de ponto, expoente ou sinal.
  if (spec.kmColumn !== null && isFilled(row[spec.kmColumn]) && !/^\d+$/.test(String(row[spec.kmColumn]).trim())) {
    issues.push({ code: "UNKNOWN_CODE", column: spec.kmColumn, issueClass: "malformed" });
  }

  // D5(d) — todo item single_choice preenchido está em S/N/A.
  for (const column of spec.columns) {
    if (componentType(spec.name, column) !== "single_choice") continue;
    const normalized = normalizeItemValue(row[column]);
    if (normalized !== null && !ITEM_VALUES.has(normalized)) {
      issues.push({ code: "UNKNOWN_CODE", column, issueClass: "not_in_vocabulary" });
    }
  }

  // D6 (parte do planejador) — sem chave de veículo não há como resolver o processo.
  const vehicleSourceKey = isFilled(row[spec.vehicleColumn]) ? String(row[spec.vehicleColumn]).trim() : null;
  if (vehicleSourceKey === null) {
    issues.push({ code: "ORPHAN_PARENT", column: spec.vehicleColumn, issueClass: "absent" });
  }

  // D5 — uma resposta por coluna single_choice preenchida e por coluna observation preenchida,
  // na ordem do catálogo, com a chave `<tabela>.<coluna>`. Coluna vazia não gera resposta.
  const answers: PlannedLegacyM02Answer[] = [];
  for (const column of spec.columns) {
    const type = componentType(spec.name, column);
    if (type !== "single_choice" && type !== "observation") continue;
    if (!isFilled(row[column])) continue;
    answers.push({
      componentKey: `${spec.name}.${column}`,
      value: type === "single_choice" ? (normalizeItemValue(row[column]) as string) : String(row[column]),
    });
  }

  const epoch =
    dateOutcome.status === "valid" ? epochForYear(Number(dateOutcome.civilDate.slice(0, 4))) : "undetermined";

  // D5 — a run é CANDIDATA: veículo resolvido para exatamente um processo é conferido pelo executor (D6).
  const run =
    direction !== null && instantUtc !== null && issues.length === 0
      ? {
          role: direction === "E" ? ("custody_yard" as const) : ("custody_exit" as const),
          startedAt: instantUtc,
          completedAt: instantUtc,
          answers,
        }
      : null;

  return {
    sourceTable: spec.name,
    sourceKey,
    vehicleInspectionType: spec.vehicleInspectionType,
    payload,
    integritySha256,
    signatureColumns,
    businessDate,
    epoch,
    direction,
    vehicleSourceKey,
    issues,
    run,
  };
}

/** Planejador PURO: valida a entrada contra o catálogo (D2) e planeja cada linha (D3 a D7). */
export function planLegacyM02Projection(input: LegacyM02ProjectionPlanInput): LegacyM02ProjectionPlan {
  const rows: PlannedLegacyM02Row[] = [];
  for (const table of input.tables) {
    const spec = requireTableSpec(table.name);
    for (const row of table.rows) rows.push(planRow(spec, row, input.snapshotDate));
  }
  return { rows };
}
