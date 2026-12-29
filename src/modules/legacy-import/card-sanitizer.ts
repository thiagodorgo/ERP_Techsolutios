import { CC_JSON_DERIVED_FIELDS, isLegacyPaymentCredential, sanitizeLegacyCardRow as screenRow } from "./card-screening.mjs";
import type { LegacyImportTableInput, RunLegacyImportInput } from "./import-batch.runner.js";
import type { RunLegacyFiscalArchiveInput } from "./importers/fiscal-documents.js";
import { M03_KEY_COLUMNS } from "./importers/m03.js";
import { LEGACY_M08_KEY_COLUMNS } from "./importers/m08.js";
import type { LegacySourceRow } from "./legacy-row.transformer.js";

type Occurrence = { table: string; column: string };
type Carrier = "rows" | "metadata";

export { CC_JSON_DERIVED_FIELDS };
export type LegacyCardPolicy = {
  readonly screenRow: (row: LegacySourceRow, table: string, occurrences: Occurrence[]) => Record<string, unknown>;
};

export const LEGACY_CARD_POLICY: LegacyCardPolicy = { screenRow };
export { isLegacyPaymentCredential };

const metadata = {
  tenantId: "metadata",
  sourceSystem: "metadata",
  manifest: "metadata",
  actorUserId: "metadata",
  existingBatchId: "metadata",
  sourceOrganizationMapVersion: "metadata",
  sourceOrganizationMap: "metadata",
  sourceSnapshot: "metadata",
  extractorVersion: "metadata",
  transformerVersion: "metadata",
  dictionaryVersion: "metadata",
  scope: "metadata",
} as const;

const FISCAL_INPUT_ROW_CARRIERS = {
  ...metadata,
  tables: "rows",
} satisfies Record<keyof RunLegacyFiscalArchiveInput, Carrier>;

const LEGACY_INPUT_ROW_CARRIERS = {
  ...FISCAL_INPUT_ROW_CARRIERS,
  targetYardLegacyId: "metadata",
  columns: "metadata",
  yardProjection: "metadata",
  userProjection: "metadata",
  departmentProjection: "rows",
  branchProjection: "rows",
  termTemplateProjection: "rows",
  geographicProjection: "rows",
  m09Projection: "rows",
  m06Projection: "rows",
  m05Projection: "rows",
  m04Projection: "rows",
  m05PresentationsProjection: "metadata",
  m03Projection: "rows",
  m03ConferenceProjection: "rows",
  m01Projection: "metadata",
  m08People: "rows",
  m02SnapshotDate: "metadata",
  m02Media: "metadata",
  m02Projection: "rows",
  m10Projection: "rows",
} satisfies Record<keyof RunLegacyImportInput, Carrier>;

const screenedOccurrences = new WeakMap<LegacySourceRow, readonly Occurrence[]>();

export function isLegacyCardRedaction(value: unknown): boolean {
  return typeof value === "string" && /\[REDACTED\]|\*{12}\d{4}/.test(value);
}

export function legacyCardOccurrences(row: LegacySourceRow): readonly Occurrence[] {
  return screenedOccurrences.get(row) ?? [];
}

export function sanitizeLegacyCardRow(row: LegacySourceRow, table = "", occurrences: Occurrence[] = []): Record<string, unknown> {
  return LEGACY_CARD_POLICY.screenRow(row, table, occurrences);
}

function screen(row: LegacySourceRow, table: string, policy: LegacyCardPolicy, protectedColumns: readonly string[] = []): LegacySourceRow {
  const occurrences: Occurrence[] = [];
  const safe = policy.screenRow(row, table, occurrences);
  if (protectedColumns.some((column) => row[column] !== safe[column] || isLegacyCardRedaction(safe[column]))) {
    throw new Error("legacy_import_sensitive_source_key");
  }
  const previous = legacyCardOccurrences(row);
  if (previous.length > 0 || occurrences.length > 0) screenedOccurrences.set(safe, [...previous, ...occurrences]);
  return safe;
}

export function sanitizeLegacyCardTable(table: LegacyImportTableInput, policy: LegacyCardPolicy): LegacyImportTableInput {
  return { ...table, rows: table.rows.map((row) => screen(row, table.name, policy, table.keyColumns)) };
}

function screenTables<T extends { readonly name: string; readonly rows: readonly LegacySourceRow[] }>(
  tables: readonly T[], policy: LegacyCardPolicy, keys: Readonly<Partial<Record<T["name"], readonly string[]>>>,
): T[] {
  return tables.map((table) => ({ ...table, rows: table.rows.map((row) => screen(row, table.name, policy, keys[table.name as T["name"]])) }));
}

function screenRows<T extends LegacySourceRow>(rows: readonly T[], table: string, policy: LegacyCardPolicy, keys: readonly string[] = []): readonly T[] {
  return rows.map((row) => screen(row, table, policy, keys) as T);
}

function screenRowGroups<R extends Readonly<Record<string, readonly LegacySourceRow[]>>>(
  groups: R, policy: LegacyCardPolicy, keys: Readonly<Partial<Record<string, string>>> = {},
): R {
  return Object.fromEntries(Object.entries(groups).map(([table, rows]) => [
    table, screenRows(rows, table, policy, keys[table] === undefined ? [] : [keys[table]]),
  ])) as R;
}

type RowCarrierKey = { [K in keyof typeof LEGACY_INPUT_ROW_CARRIERS]: typeof LEGACY_INPUT_ROW_CARRIERS[K] extends "rows" ? K : never }[keyof typeof LEGACY_INPUT_ROW_CARRIERS];

export function screenLegacyImportInput(input: RunLegacyImportInput, policy: LegacyCardPolicy): RunLegacyImportInput {
  const {
    departmentProjection, branchProjection, termTemplateProjection, geographicProjection, m09Projection, m06Projection, m05Projection, m04Projection,
    m03Projection, m03ConferenceProjection, m08People, m02Projection, m10Projection,
  } = input;
  const screenOptional = (rows: readonly LegacySourceRow[] | undefined, table: string) => rows && screenRows(rows, table, policy);
  const screened = {
    m08People: m08People && { ...m08People, rows: screenRowGroups(m08People.rows, policy, LEGACY_M08_KEY_COLUMNS) },
    tables: input.tables.map((table) => sanitizeLegacyCardTable(table, policy)),
    departmentProjection: departmentProjection && {
      ...departmentProjection,
      departmentRows: screenRows(departmentProjection.departmentRows, "departamentos", policy, ["dt_id"]),
      userRows: screenRows(departmentProjection.userRows, "usuarios", policy, ["us_id"]),
    },
    branchProjection: branchProjection && {
      ...branchProjection,
      sectorRows: screenRows(branchProjection.sectorRows, "setores", policy, ["st_id"]),
      uopRows: screenRows(branchProjection.uopRows, "uop", policy, ["uop_id"]),
    },
    termTemplateProjection: termTemplateProjection && {
      ...termTemplateProjection,
      patioRows: screenRows(termTemplateProjection.patioRows, "patios", policy, ["pa_id"]),
    },
    geographicProjection: geographicProjection && {
      ...geographicProjection,
      historicalRecords: geographicProjection.historicalRecords.map((record) => {
        const payload = screen(record.payload, record.sourceTable, policy);
        if (payload !== record.payload) throw new Error("legacy_import_sensitive_prepared_projection");
        return record;
      }),
    },
    m09Projection: m09Projection && {
      ...m09Projection,
      authorityUnitRows: m09Projection.authorityUnitRows && {
        sectorRows: screenRows(m09Projection.authorityUnitRows.sectorRows, "setores", policy, ["st_id"]),
        delegaciaRows: screenRows(m09Projection.authorityUnitRows.delegaciaRows, "delegacias", policy, ["de_id"]),
        uopRows: screenRows(m09Projection.authorityUnitRows.uopRows, "uop", policy, ["uop_id"]),
      },
      atendimentoRows: screenOptional(m09Projection.atendimentoRows, "atendimento"),
      atendimentoSeguradoraRows: screenOptional(m09Projection.atendimentoSeguradoraRows, "atendimento_seguradora"),
      autoridadeRows: screenOptional(m09Projection.autoridadeRows, "autoridades"),
      departamentoRows: screenOptional(m09Projection.departamentoRows, "departamentos"),
      motoristaRows: screenOptional(m09Projection.motoristaRows, "motoristas"),
      reboqueRows: screenOptional(m09Projection.reboqueRows, "reboques"),
      userRows: screenOptional(m09Projection.userRows, "usuarios"),
      veiculoAutorizadoRows: screenOptional(m09Projection.veiculoAutorizadoRows, "veiculos_autorizados"),
      veiculoRows: screenOptional(m09Projection.veiculoRows, "veiculos"),
    },
    m05Projection: m05Projection && { ...m05Projection, rows: screenRowGroups(m05Projection.rows, policy) },
    m04Projection: m04Projection && {
      ...m04Projection,
      rows: Object.fromEntries(Object.entries(m04Projection.rows).map(([table, rows]) => [
        table,
        rows?.map((source) => {
          // A identidade da linha é o `sourceKey` do extrator: se ela própria parecer cartão, recusa o lote.
          screen({ sourceKey: source.sourceKey }, table, policy, ["sourceKey"]);
          return { ...source, row: screen(source.row, table, policy) };
        }),
      ])),
    },
    m06Projection: m06Projection && {
      ...m06Projection, rows: screenRowGroups(m06Projection.rows, policy),
      vehicleItems: screenOptional(m06Projection.vehicleItems, "veiculos_itens"),
    },
    m03Projection: m03Projection && { ...m03Projection, rows: screenRowGroups(m03Projection.rows, policy, M03_KEY_COLUMNS) },
    m03ConferenceProjection: m03ConferenceProjection && {
      ...m03ConferenceProjection,
      sources: m03ConferenceProjection.sources.map((source) => ({ ...source, rows: screenRows(source.rows, source.source, policy) })),
      priceSources: m03ConferenceProjection.priceSources?.map((source) => ({ ...source, rows: screenRows(source.rows, source.source, policy) })),
    },
    m02Projection: m02Projection && { ...m02Projection, tables: screenTables(m02Projection.tables, policy, {}) },
    m10Projection: m10Projection && {
      ...m10Projection,
      payments: screenOptional(m10Projection.payments, "pagamentos"),
      stornos: screenOptional(m10Projection.stornos, "estornos"),
      webhooks: screenOptional(m10Projection.webhooks, "webhook"),
      notasFiscais: screenOptional(m10Projection.notasFiscais, "documentos_fiscais"),
    },
  } satisfies Pick<RunLegacyImportInput, RowCarrierKey>;
  return { ...input, ...screened };
}

export function screenLegacyFiscalArchiveInput(input: RunLegacyFiscalArchiveInput, policy: LegacyCardPolicy, keys: Readonly<Record<RunLegacyFiscalArchiveInput["tables"][number]["name"], readonly string[]>>): RunLegacyFiscalArchiveInput {
  const carrier: keyof RunLegacyFiscalArchiveInput = "tables";
  return { ...input, [carrier]: screenTables(input[carrier], policy, keys) };
}

export function legacyCardDerivative(row: LegacySourceRow): Partial<Record<(typeof CC_JSON_DERIVED_FIELDS)[number], string>> {
  const body = row.cc_json;
  const fromBody = body && typeof body === "object" && "card_last4" in body ? body.card_last4 : undefined;
  const numbers = [fromBody, row.cc_cart_num].filter((value): value is string => typeof value === "string" && /^\*{12}\d{4}$/.test(value));
  return numbers.length > 0 && numbers.every((number) => number === numbers[0]) ? { card_last4: numbers[0] } : {};
}
