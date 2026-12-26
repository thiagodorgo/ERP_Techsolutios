import type { LegacyColumnInventoryRow, LegacyColumnPlan } from "../legacy-column-plan.js";

export const LEGACY_M06_TABLES = ["leilao_nome", "leilao_classificacao", "leilao_veiculos", "classificacao_veiculos"] as const;
export type LegacyM06Table = (typeof LEGACY_M06_TABLES)[number];
export const LEGACY_M06_KEY_COLUMNS: Readonly<Record<LegacyM06Table, string>> = {
  leilao_nome: "le_id", leilao_classificacao: "lc_id", leilao_veiculos: "lv_id", classificacao_veiculos: "cv_id",
};
const COLUMNS: Readonly<Record<LegacyM06Table, readonly string[]>> = {
  leilao_nome: ["le_id", "le_empresa", "le_nome", "le_apagado", "le_data", "le_classificacao", "le_cadastro", "le_status", "le_data_edital"],
  leilao_classificacao: ["lc_id", "lc_empresa", "lc_nome", "lc_apagado"],
  leilao_veiculos: ["lv_id", "lv_id_leilao", "lv_id_veic", "lv_classificacao", "lv_status", "lv_apagado", "lv_valor_divida", "lv_valor_arremate"],
  classificacao_veiculos: ["cv_id", "cv_nome", "cv_dias"],
};
const LEGACY_M06_EXPECTED_ROWS = 24;

export function compileLegacyM06ColumnPlan(rows: readonly LegacyColumnInventoryRow[]): readonly LegacyColumnPlan[] {
  if (rows.length !== LEGACY_M06_EXPECTED_ROWS) throw new Error(`legacy_m06_column_count:${rows.length}`);
  const seen = new Set<string>();
  const plan = rows.map((row) => {
    const [table, column, extra] = row.itemId.split(".");
    if (extra !== undefined || !table || !column || !LEGACY_M06_TABLES.includes(table as LegacyM06Table)
      || !COLUMNS[table as LegacyM06Table].includes(column) || seen.has(row.itemId)) {
      throw new Error(`legacy_m06_column_invalid:${row.itemId}`);
    }
    seen.add(row.itemId);
    return Object.freeze({ ...row, table, column, destination: "historical_record" as const });
  });
  return Object.freeze(plan);
}
