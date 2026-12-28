import type { LegacySourceRow } from "../legacy-row.transformer.js";
import type { LegacyM05Table } from "./m05.js";

export type M05RecordYard = {
  readonly id: string;
  readonly branchId: string | null;
};

const yardColumn: Readonly<Partial<Record<LegacyM05Table, string>>> = {
  patios: "pa_id",
  patio_split: "ps_patio",
  itens_planilha_setor_split: "ips_patio",
};

export function m05YardSourceKey(table: LegacyM05Table, row: LegacySourceRow): string | null {
  const column = yardColumn[table];
  if (!column) return null;
  const value = row[column];
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint") return null;
  const key = String(value).trim();
  // O cadastro usa a própria chave física; nos splits, zero é referência vazia.
  return key && (table === "patios" || key !== "0") ? key : null;
}
