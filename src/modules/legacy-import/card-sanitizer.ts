import { isLegacyPaymentCredential, sanitizeLegacyCardRow as screenRow } from "./card-screening.mjs";
import type { LegacyImportTableInput, RunLegacyImportInput } from "./import-batch.runner.js";
import type { RunLegacyFiscalArchiveInput } from "./importers/fiscal-documents.js";
import { M03_KEY_COLUMNS } from "./importers/m03.js";
import type { LegacySourceRow } from "./legacy-row.transformer.js";

type Occurrence = { table: string; column: string };
type Carrier = "rows" | "metadata";

export const CC_JSON_DERIVED_FIELDS = ["card_last4"] as const;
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
  columns: "metadata",
  departmentProjection: "rows",
  branchProjection: "rows",
  geographicProjection: "rows",
  m09Projection: "rows",
  m06Projection: "rows",
  m05Projection: "rows",
  m03Projection: "rows",
  m03ConferenceProjection: "rows",
  m01Projection: "metadata",
  m02Projection: "rows",
  m10Projection: "rows",
} satisfies Record<keyof RunLegacyImportInput, Carrier>;

const screenedOccurrences = new WeakMap<LegacySourceRow, readonly Occurrence[]>();

export function legacyCardOccurrences(row: LegacySourceRow): readonly Occurrence[] {
  return screenedOccurrences.get(row) ?? [];
}

export function sanitizeLegacyCardRow(row: LegacySourceRow, table = "", occurrences: Occurrence[] = []): Record<string, unknown> {
  return LEGACY_CARD_POLICY.screenRow(row, table, occurrences);
}

function screen(row: LegacySourceRow, table: string, policy: LegacyCardPolicy, protectedColumns: readonly string[] = []): LegacySourceRow {
  const occurrences: Occurrence[] = [];
  const safe = policy.screenRow(row, table, occurrences);
  if (protectedColumns.some((column) => row[column] !== safe[column])) {
    throw new Error("legacy_import_sensitive_source_key");
  }
  if (occurrences.length > 0) screenedOccurrences.set(safe, occurrences);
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

function screenProjection(value: unknown, policy: LegacyCardPolicy, table = ""): unknown {
  if (Array.isArray(value)) return value.map((entry) => screenProjection(entry, policy, table));
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return value;
  const object = value as Record<string, unknown>;
  const source = typeof object.source === "string" ? object.source
    : typeof object.name === "string" && Array.isArray(object.rows) ? object.name : table;
  if (Array.isArray(object.rows) && source) {
    return { ...object, rows: (object.rows as LegacySourceRow[]).map((row) => screen(row, source, policy)) };
  }
  const children = Object.entries(object).map(([key, child]) => {
    if (Array.isArray(child) || (child && typeof child === "object")) {
      return [key, screenProjection(child, policy, key)] as const;
    }
    return [key, child] as const;
  });
  // A folha pode ser linha lateral. Preserva as estruturas de metadados e o hash das linhas benignas.
  return screen(Object.fromEntries(children), source, policy);
}

export function screenLegacyImportInput(input: RunLegacyImportInput, policy: LegacyCardPolicy): RunLegacyImportInput {
  const projections = Object.entries(input).filter(([key, value]) => key !== "tables" && key !== "m03Projection" && value !== undefined
    && LEGACY_INPUT_ROW_CARRIERS[key as keyof RunLegacyImportInput] === "rows");
  const m03Projection = input.m03Projection;
  const safeM03 = m03Projection && {
    ...m03Projection,
    rows: Object.fromEntries(Object.entries(m03Projection.rows).map(([table, rows]) => [
      table, rows.map((row) => screen(row, table, policy, [M03_KEY_COLUMNS[table as keyof typeof M03_KEY_COLUMNS]])),
    ])),
  };
  return {
    ...input,
    ...(safeM03 ? { m03Projection: safeM03 } : {}),
    ...Object.fromEntries(projections.map(([key, value]) => [key, screenProjection(value, policy)])),
    tables: input.tables.map((table) => sanitizeLegacyCardTable(table, policy)),
  };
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
