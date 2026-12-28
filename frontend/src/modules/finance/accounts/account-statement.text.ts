import type { FinancialEntry } from "../entries/financial-entries.types";

/** O que a linha do extrato diz: a descrição escrita pela pessoa ou, sem ela, de onde o lançamento veio. */
export function entryText(entry: Pick<FinancialEntry, "description" | "reversalOf" | "titleId">): string {
  if (entry.description?.trim()) return entry.description.trim();
  if (entry.reversalOf) return "Estorno";
  return entry.titleId ? "Baixa de título" : "Lançamento avulso";
}
