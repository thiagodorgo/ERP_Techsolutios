import type { LegacySourceRow } from "../legacy-row.transformer.js";
import type { LegacyM05Table } from "./m05.js";

export type M05RecordYard = {
  readonly id: string;
  readonly branchId: string | null;
};

export const M05_YARD_LINK_SOURCES = ["patios", "patio_split", "itens_planilha_setor_split"] as const;
export type M05YardLinkSource = (typeof M05_YARD_LINK_SOURCES)[number];

export type M05YardLinkRepair = {
  readonly tenantId: string;
  readonly batchId: string;
  readonly sourceSystem: string;
  readonly source: M05YardLinkSource;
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

export function resolveExactM05RecordYard(
  candidates: readonly (M05RecordYard | null)[],
  branchId: string | null,
): M05RecordYard | undefined {
  const yard = candidates.length === 1 ? candidates[0] : null;
  return yard && (!branchId || !yard.branchId || yard.branchId === branchId) ? yard : undefined;
}

export function storedM05YardSourceKey(source: M05YardLinkSource, sourceKey: string, payload: unknown): string | null {
  if (source === "patios") return m05YardSourceKey(source, { pa_id: sourceKey });
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  return m05YardSourceKey(source, payload as LegacySourceRow);
}
