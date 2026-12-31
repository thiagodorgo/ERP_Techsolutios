import type { FinancialEntry } from "../entries/financial-entries.types";

const SYSTEM_CATEGORIES: Readonly<Record<string, string>> = {
  cheque_clearing: "Compensação de cheque",
  cheque_bounce: "Devolução de cheque",
};

/** A categoria como a pessoa lê: a que o sistema grava no cheque tem nome próprio; a digitada sai como foi escrita. */
export function categoryLabel(category: string): string {
  return SYSTEM_CATEGORIES[category] ?? category;
}

/** O que a linha do extrato diz: a descrição escrita pela pessoa ou, sem ela, de onde o lançamento veio. */
export function entryText(entry: Pick<FinancialEntry, "description" | "reversalOf" | "titleId">): string {
  if (entry.description?.trim()) return entry.description.trim();
  if (entry.reversalOf) return "Estorno";
  return entry.titleId ? "Baixa de título" : "Lançamento avulso";
}
