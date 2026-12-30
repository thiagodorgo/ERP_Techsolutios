import { ApiError } from "../../services/api/client";

/** O registro nasceu de um gasto que o autor retirou do relatório: tentar de novo não resolve, lançar o gasto de novo sim. */
export function withdrawnExpenseMessage(cause: unknown, fallback: string): string {
  return cause instanceof ApiError && cause.reason === "expense_withdrawn"
    ? "O autor retirou este gasto do relatório de despesas. Para voltar a contar, lance o gasto de novo."
    : fallback;
}
