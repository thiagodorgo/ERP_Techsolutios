import type { LegacyColumnInventoryRow, LegacyColumnPlan } from "../legacy-column-plan.js";

export const LEGACY_M04_ENTRY_IDS = [
  "E-014", "E-017", "E-019", "E-025", "E-026", "E-071", "E-072", "E-075", "E-080", "E-085", "E-086", "E-087", "E-089", "E-091", "E-092", "E-093", "E-095", "E-097", "E-098", "E-099", "E-100", "E-152", "E-195",
] as const;

const COUNTS: Readonly<Record<string, number>> = Object.freeze({
  atendimento_seguradora: 1, auto_socorro: 36, bancos: 30, centro_custo: 5,
  conta_corrente: 22, contas: 40, financeiras: 2, historico: 13,
  origem_conta: 4, patio_split: 1, patios: 1, pessoas: 27, veiculos: 2, veiculos_custo: 7,
});
const ORIGIN_COUNTS: Readonly<Record<string, number>> = Object.freeze({
  "F3v2/dinheiro": 124, "F3v2/veiculos": 40, "F3v2/vistoria-pessoas": 27,
});
const DESCRIPTIONS = new Set([
  "correspondencia → LegacyRecordMap", "historico → HistoricalRecord", "sem_destino → (sem destino)",
  ...["FinancialAccount", "CostCenter", "FinancialTitle", "FinancialEntry", "FinancialReconciliationLink", "Customer", "FinancialInstitution", "FinancialCategory", "Supplier"].map((name) => `trabalho → ${name}`),
]);
export type LegacyM04InventoryRow = LegacyColumnInventoryRow & { readonly origin: string };

/** Compila o inventário, sem executar qualquer gravação ou integração externa. */
export function compileLegacyM04ColumnPlan(rows: readonly LegacyM04InventoryRow[]): readonly LegacyColumnPlan[] {
  if (rows.length !== 191) throw new Error(`legacy_m04_column_count:${rows.length}`);
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  const origins = new Map<string, number>();
  const plan = rows.map((row) => {
    const match = /^([a-z_]+)\.([a-z0-9_]+)$/.exec(row.itemId);
    if (!match || !Object.hasOwn(COUNTS, match[1]!) || seen.has(row.itemId)) throw new Error(`legacy_m04_column_invalid:${row.itemId}`);
    if (!Object.hasOwn(ORIGIN_COUNTS, row.origin)) throw new Error(`legacy_m04_origin_invalid:${row.origin}`);
    if (!DESCRIPTIONS.has(row.description)) throw new Error(`legacy_m04_destination_invalid:${row.itemId}`);
    if (!["ativo", "sempre_vazia", "sem_uso_no_codigo", "so_leitura"].includes(row.usage)) throw new Error(`legacy_m04_usage_invalid:${row.itemId}`);
    seen.add(row.itemId);
    counts.set(match[1]!, (counts.get(match[1]!) ?? 0) + 1);
    origins.set(row.origin, (origins.get(row.origin) ?? 0) + 1);
    const destination = row.usage === "sempre_vazia" ? "structure_only" : row.description.startsWith("correspondencia") ? "record_map" : "historical_record";
    return Object.freeze({ ...row, table: match[1]!, column: match[2]!, destination } as LegacyColumnPlan);
  });
  for (const [table, count] of Object.entries(COUNTS)) if (counts.get(table) !== count) throw new Error(`legacy_m04_table_count:${table}`);
  for (const [origin, count] of Object.entries(ORIGIN_COUNTS)) if (origins.get(origin) !== count) throw new Error(`legacy_m04_origin_count:${origin}`);
  return Object.freeze(plan);
}

/** Texto decimal exato; vazio permanece ausente, sem arredondamento. */
export function legacyM04MoneyToCents(value: string | null | undefined): bigint | null {
  if (value == null || value.trim() === "") return null;
  const match = /^([+-]?)(\d+)(?:[.,](\d{1,2}))?$/.exec(value.trim());
  if (!match) throw new Error("legacy_m04_money_invalid");
  const cents = BigInt(match[2]!) * 100n + BigInt((match[3] ?? "").padEnd(2, "0"));
  return match[1] === "-" ? -cents : cents;
}

export type LegacyM04ReadResult =
  | { readonly kind: "ready"; readonly values: Readonly<Record<string, string | null>> }
  | { readonly kind: "hold"; readonly reason: "unknown_table" | "unknown_column" | "invalid_value" | "unexpected_structural_value" };

/** Lê apenas o inventário selecionado; não grava, converte nem preenche ausências. */
export function readLegacyM04Columns(
  plan: readonly LegacyColumnPlan[], table: string, input: Readonly<Record<string, unknown>>,
): LegacyM04ReadResult {
  const columns = new Map(plan.filter((item) => item.table === table).map((item) => [item.column, item]));
  if (columns.size === 0) return { kind: "hold", reason: "unknown_table" };
  const values: Record<string, string | null> = Object.create(null) as Record<string, string | null>;
  for (const [column, value] of Object.entries(input)) {
    const spec = columns.get(column);
    if (!spec) return { kind: "hold", reason: "unknown_column" };
    if (value !== null && typeof value !== "string") return { kind: "hold", reason: "invalid_value" };
    if (spec.destination === "structure_only" && value !== null && value.trim() !== "") return { kind: "hold", reason: "unexpected_structural_value" };
    values[column] = value;
  }
  return { kind: "ready", values: Object.freeze(values) };
}
