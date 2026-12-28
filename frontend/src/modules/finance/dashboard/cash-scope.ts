import { formatBRL } from "../titles/financial-titles.adapter";
import type { FinancialSummary } from "./financial-summary.types";

/** O saldo em caixa com o recorte dito: soma parcial nunca passa por total, e conta fora do acesso nunca vira R$ 0,00. */
export function cashScope(cash: FinancialSummary["cash"]) {
  const { partial = false, accountCount } = cash;
  const accounts = `${accountCount.toLocaleString("pt-BR")} ${accountCount === 1 ? "conta ativa" : "contas ativas"}`;
  if (partial && accountCount === 0) return { partial, value: "Sem acesso", hint: "contas divididas com pátios fora do seu acesso" };
  return { partial, value: formatBRL(cash.totalBalance), hint: partial ? `só ${accounts} do seu acesso` : accounts };
}
